package com.leapmore.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.RemoteViews;
import android.widget.TextView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.FutureTask;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class WidgetLayoutTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();

    private int dp(int size) {
        return Math.round(context.getResources().getDisplayMetrics().density * size);
    }

    private Rect bounds(View root, int id) {
        View child = root.findViewById(id);
        Rect rect = new Rect();
        child.getDrawingRect(rect);
        ((ViewGroup) root).offsetDescendantRectToMyCoords(child, rect);
        return rect;
    }

    private View render(int size, int width, int height, String theme, boolean canLocate) throws Exception {
        return render(size, width, height, theme, canLocate, false);
    }

    private View render(int size, int width, int height, String theme, boolean canLocate, boolean empty) throws Exception {
        FutureTask<View> task = new FutureTask<>(() -> draw(size, width, height, theme, canLocate, empty));
        InstrumentationRegistry.getInstrumentation().runOnMainSync(task);
        return task.get();
    }

    private View draw(int size, int width, int height, String theme, boolean canLocate, boolean empty) throws Exception {
        JSONObject data = empty ? new JSONObject() : new JSONObject("""
            {"vehicleName":"我的 C10","range":"195 km","rangeLabel":"剩余续航","soc":"42%","state":"已驻车",
             "charging":"未插枪","chargeStatus":"unplugged","locked":"已锁","inside":"24℃",
             "odometer":"12,345 km","simulated":true,"canLock":true,"canControl":true}
            """);
        data.put("colorScheme", theme).put("canLocate", canLocate);
        boolean legacy = "snapshot".equals(theme);
        if (legacy || "wide-snapshot".equals(theme)) {
            Bitmap bitmap = Bitmap.createBitmap(legacy ? 256 : 320, legacy ? 256 : 252, Bitmap.Config.ARGB_8888);
            bitmap.eraseColor(0xff2875bb);
            int x = legacy ? 128 : 237, y = legacy ? 128 : 151;
            bitmap.setPixel(x, y, 0xffff00ff);
            bitmap.setPixel(x + 6, y + 3, 0xffff8800); // A nearby landmark must stay fixed relative to the pin.
            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes);
            data.put("simulated", false).put("mapImage", android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP));
        }
        if ("no-snapshot".equals(theme)) data.put("simulated", false);
        if ("vehicle".equals(theme)) data.put("vehicleArt", "c10");
        if ("reev".equals(theme)) data.put("vehicleArt", "c10").put("fuel", "65%")
            .put("range", "1025 km").put("electricRange", "175 km").put("fuelRange", "850 km");
        if (theme.startsWith("chips")) {
            data.put("tireBars", new org.json.JSONArray("[\"2.31\",\"2.29\",\"2.30\",\"2.31\"]"));
            boolean zoom = theme.equals("chips-zoom");
            data.put("reportTime", "20:35").put("colorScheme", zoom ? "dark" : "light");
            data.put("layouts", new JSONObject().put("large", new JSONObject()
                .put("upperScale", zoom ? 1.15 : 1).put("upperRatio", zoom ? 70 : 79)
                .put("buttonScale", zoom ? 1.25 : 1)));
        }
        if (theme.startsWith("fields")) {
            boolean zoom = theme.endsWith("-zoom");
            String keys = theme.equals("fields-none") ? "[]" : theme.equals("fields-pair") ?
                "['doors','temperature']" : "['temperature','doors','tires','mileage','doors','unknown']";
            JSONObject layout = new JSONObject().put("fields", new org.json.JSONArray(keys));
            if (zoom) {
                layout.put("upperScale", 1.15).put("buttonScale", 1.25).put("upperRatio", size == 2 ? 56 : size == 4 ? 50 : 70);
                data.put("odometer", "123,456 km").put("soc", "100%").put("range", "1025 km").put("inside", "-12.5℃");
            }
            data.put("tireBars", new org.json.JSONArray("['2.31','—','2.29','2.30']"));
            if (theme.equals("fields-private")) data.put("odometer", "").put("tireAlert", true);
            data.put("layouts", new JSONObject().put(size == 2 ? "small" : size == 4 ? "medium" : "large", layout));
            data.put("reportTime", "20:35").put("colorScheme", zoom ? "dark" : "light");
        }
        RemoteViews remote = new LeapWidget.Card(context, data, true).render(size, false, width, height);
        View view = remote.apply(context, new FrameLayout(context));
        view.measure(View.MeasureSpec.makeMeasureSpec(dp(width), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(dp(height), View.MeasureSpec.EXACTLY));
        view.layout(0, 0, dp(width), dp(height));
        if ("true".equals(InstrumentationRegistry.getArguments().getString("widgetSnapshots"))) {
            File png = new File(context.getCacheDir(), "widget-" + theme + (empty ? "-empty-" : "-") + width + "x" + height + ".png");
            try (FileOutputStream stream = new FileOutputStream(png)) {
                Bitmap bitmap = Bitmap.createBitmap(view.getWidth(), view.getHeight(), Bitmap.Config.ARGB_8888);
                view.draw(new Canvas(bitmap));
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream);
            }
        }
        return view;
    }

    @Test
    public void emptyWidgetInvitesSyncWithoutVehicleActions() throws Exception {
        for (String theme : new String[] {"light", "dark"}) {
            View view = render(2, 156, 156, theme, false, true);
            TextView prompt = view.findViewById(R.id.widget_prompt);
            assertEquals("打开应用同步车况", prompt.getText().toString());
            assertEquals(0, prompt.getLayout().getEllipsisCount(0));
            assertNull(view.findViewById(R.id.widget_actions));
            assertNull(view.findViewById(R.id.widget_map));
        }
    }

    @Test
    public void launcherSizesKeepRangeAndControlsVisible() throws Exception {
        for (String theme : new String[] {"light", "dark"}) {
            for (int[] spec : new int[][] {{2, 156, 156}, {4, 192, 105}, {4, 260, 120}, {4, 322, 156}, {4, 360, 160}, {4, 368, 156}, {6, 230, 230}, {6, 300, 240}, {6, 322, 330}, {6, 368, 330}}) {
                View view = render(spec[0], spec[1], spec[2], theme, true);
                boolean dark = theme.equals("dark");
                GradientDrawable upper = (GradientDrawable) view.findViewById(R.id.widget_panel).getBackground();
                GradientDrawable lower = (GradientDrawable) view.findViewById(R.id.widget_root).getBackground();
                assertEquals(context.getColor(dark ? R.color.widget_overview_dark : R.color.widget_overview_light),
                    upper.getColor().getDefaultColor());
                assertEquals(context.getColor(dark ? R.color.widget_surface_dark : R.color.widget_surface_light),
                    lower.getColor().getDefaultColor());
                assertNull(view.findViewById(R.id.widget_car));
                TextView range = view.findViewById(R.id.widget_range);
                assertEquals("195 km", range.getText().toString());
                assertEquals(0, range.getLayout().getEllipsisCount(0));
                assertTrue("range clipped in " + theme + " " + spec[1] + "x" + spec[2]
                    + " (available " + range.getHeight() + "px, needs " + range.getLayout().getHeight() + "px)",
                    range.getHeight() >= range.getLayout().getHeight());
                assertEquals(spec[0] == 6, view.findViewById(R.id.widget_map).getVisibility() == View.VISIBLE);
                if (spec[0] == 6) {
                    Rect map = bounds(view, R.id.widget_map);
                    Rect reading = bounds(view, R.id.widget_range);
                    Rect battery = bounds(view, R.id.widget_energy_soc);
                    Rect plug = bounds(view, R.id.widget_energy_charge);
                    assertEquals(bounds(view, R.id.widget_panel), map);
                    assertEquals(0, map.left);
                    assertEquals(view.getWidth(), map.right);
                    assertEquals(bounds(view, R.id.widget_actions).top, map.bottom);
                    Rect pin = bounds(view, R.id.widget_map_pin);
                    assertEquals(.74f, pin.exactCenterX() / map.width(), .01f);
                    assertEquals(.60f, pin.exactCenterY() / map.height(), .01f);
                    assertTrue("location opens from pin area", bounds(view, R.id.widget_location).contains(pin));
                    assertTrue("metrics clear the marker", bounds(view, R.id.widget_metrics).right <= pin.left);
                    assertTrue("caption clears the marker", bounds(view, R.id.widget_place).top >= pin.bottom);
                    assertTrue("battery to the right", battery.left >= reading.right);
                    assertEquals(View.GONE, view.findViewById(R.id.widget_energy_fuel).getVisibility());
                    assertTrue("charging details below battery", plug.top >= battery.bottom);
                    assertTrue("pin below reading", pin.top >= plug.bottom);
                    assertTrue("map visible", map.height() > dp(85));
                }
                ViewGroup controls = view.findViewById(R.id.widget_actions);
                assertEquals(spec[0] == 2 ? 2 : 4, controls.getChildCount());
                for (int i = 0; i < controls.getChildCount(); i++) {
                    View button = controls.getChildAt(i);
                    assertTrue(button.getWidth() >= dp(48) - 1);
                    assertTrue(button.getHeight() >= dp(48) - 1);
                }
            }
        }
    }

    @Test
    public void customLayoutIsNotANewReport() {
        String old = "{\"upperScale\":1,\"soc\":\"42%\"}";
        String resized = "{\"soc\":\"42%\",\"layouts\":{\"large\":{\"buttonScale\":1.25}}}";
        assertTrue(LeapWidgetPlugin.onlyLayoutChanged(old, resized));
        assertTrue(LeapWidgetPlugin.onlyLayoutChanged(resized, resized.replace("1.25", "1.1")));
        assertFalse(LeapWidgetPlugin.onlyLayoutChanged(resized, resized.replace("42%", "41%")));
    }

    @Test
    public void largeChipsFitAboveTheScaledActions() throws Exception {
        for (int[] spec : new int[][] {{192,230}, {230,230}, {267,304}, {322,330}, {368,360}}) {
            for (String theme : new String[] {"chips", "chips-zoom"}) {
                View view = render(6, spec[0], spec[1], theme, true);
                Rect details = bounds(view, R.id.widget_details);
                ViewGroup metrics = view.findViewById(R.id.widget_metrics);
                assertEquals(4, metrics.getChildCount());
                assertTrue(theme + " " + spec[0] + " chips fit", details.contains(bounds(view, R.id.widget_metrics)));
                assertTrue(details.bottom <= bounds(view, R.id.widget_actions).top);
                assertTrue(bounds(view, R.id.widget_metrics).right < bounds(view, R.id.widget_map_pin).left);
                for (int i = 0; i < metrics.getChildCount(); i++) {
                    View chip = metrics.getChildAt(i);
                    assertNotNull(chip.getBackground());
                    int[] ids = i == 0 ? new int[] {R.id.widget_front_left, R.id.widget_rear_right, R.id.widget_label}
                        : new int[] {R.id.widget_label, R.id.widget_detail};
                    for (int id : ids) {
                        TextView value = chip.findViewById(id);
                        String note = theme + " " + spec[0] + " " + value.getText();
                        assertEquals(note, 0, value.getLayout().getEllipsisCount(0));
                        assertTrue(note, value.getHeight() >= value.getLayout().getHeight());
                    }
                }
            }
        }
        View normal = render(6, 322, 330, "chips", true);
        View zoom = render(6, 322, 330, "chips-zoom", true);
        assertEquals(dp(99), bounds(zoom, R.id.widget_actions).height(), 1);
        assertTrue(bounds(zoom, R.id.widget_icon).height() > bounds(normal, R.id.widget_icon).height());
        View privateCard = render(6, 322, 331, "chips", false);
        assertTrue(bounds(privateCard, R.id.widget_pressures).right < bounds(privateCard, R.id.widget_metrics).left);
        assertEquals(View.GONE, privateCard.findViewById(R.id.widget_map).getVisibility());
    }

    @Test
    public void legacySnapshotsDefaultToLargeReadingsOnly() throws Exception {
        assertEquals(View.VISIBLE, render(6, 368, 254, "light", true).findViewById(R.id.widget_metrics).getVisibility());
        assertEquals(View.GONE, render(4, 368, 254, "light", true).findViewById(R.id.widget_metrics).getVisibility());
        assertEquals(View.GONE, render(4, 368, 156, "light", true).findViewById(R.id.widget_metrics).getVisibility());
    }

    @Test
    public void orderedReadingsFitCompactCardsAndKeepControls() throws Exception {
        for (int[] spec : new int[][] {{2,116,118}, {2,156,156}, {2,172,172}, {4,192,105}, {4,267,158}, {4,323,158}}) {
            for (String theme : new String[] {"fields", "fields-zoom", "fields-pair"}) {
                View root = render(spec[0], spec[1], spec[2], theme, false);
                String note = theme + " " + spec[1] + "x" + spec[2];
                ViewGroup first = root.findViewById(R.id.widget_inline);
                ViewGroup second = root.findViewById(R.id.widget_inline_second);
                boolean pair = theme.equals("fields-pair");
                assertEquals(note, pair || spec[0] == 2 ? 2 : 4, first.getChildCount());
                assertEquals(note, !pair && spec[0] == 2 ? 2 : 0, second.getChildCount());
                assertTrue(note, first.getChildAt(0).getContentDescription().toString().startsWith(pair ? "车门" : "车温"));
                if (!pair) assertEquals("最低胎压 2.29 bar",
                    (spec[0] == 2 ? second.getChildAt(0) : first.getChildAt(2)).getContentDescription());
                for (ViewGroup row : new ViewGroup[] { first, second }) {
                    if (row.getChildCount() == 0) continue;
                    Rect box = bounds(root, row.getId());
                    assertTrue(note + " above buttons", box.bottom <= bounds(root, R.id.widget_actions).top);
                    assertTrue(note + " below range", box.top >= bounds(root, R.id.widget_range).bottom);
                    for (int i = 0; i < row.getChildCount(); i++) {
                        TextView cell = (TextView) row.getChildAt(i);
                        assertNotNull(cell.getBackground());
                        assertEquals(note + " " + cell.getText(), 0, cell.getLayout().getEllipsisCount(0));
                        assertTrue(note + " " + cell.getText(), cell.getHeight() >= cell.getLayout().getHeight());
                    }
                }
                TextView range = root.findViewById(R.id.widget_range);
                assertTrue(note + " range", range.getHeight() >= range.getLayout().getHeight());
                assertTrue(note + " actions", bounds(root, R.id.widget_actions).height() >= dp(48) - 1);
            }
        }
    }

    @Test
    public void fieldsKeepOrderRespectPermissionsAndCanAllBeHidden() throws Exception {
        View card = render(6, 323, 304, "fields", true);
        ViewGroup details = card.findViewById(R.id.widget_metrics);
        assertEquals(4, details.getChildCount());
        assertEquals("车温", ((TextView) details.getChildAt(0).findViewById(R.id.widget_label)).getText());
        assertEquals(R.id.widget_pressures, details.getChildAt(2).getId());
        View empty = render(6, 323, 304, "fields-none", true);
        assertEquals(0, ((ViewGroup) empty.findViewById(R.id.widget_metrics)).getChildCount());
        assertTrue(bounds(empty, R.id.widget_location).contains(bounds(empty, R.id.widget_map_pin)));
        View restricted = render(4, 267, 158, "fields-private", false);
        ViewGroup compact = restricted.findViewById(R.id.widget_inline);
        assertEquals(3, compact.getChildCount());
        assertEquals("胎压 异常", compact.getChildAt(2).getContentDescription().toString().trim());
        View noMap = render(6, 323, 304, "fields-private", false);
        assertEquals(1, ((ViewGroup) noMap.findViewById(R.id.widget_metrics)).getChildCount());
        assertTrue(bounds(noMap, R.id.widget_metrics_left).right <= bounds(noMap, R.id.widget_metrics).left);
    }

    @Test
    public void tallLauncherKeepsCarAboveFullMapPin() throws Exception {
        View view = render(6, 368, 520, "vehicle", true);
        Rect map = bounds(view, R.id.widget_map);
        assertEquals(bounds(view, R.id.widget_panel), map);
        assertTrue(map.height() > dp(400));
        Rect car = bounds(view, R.id.widget_vehicle);
        assertTrue(car.bottom < bounds(view, R.id.widget_map_pin).top);
        View medium = render(4, 368, 168, "vehicle", true);
        Rect middle = bounds(medium, R.id.widget_vehicle);
        assertEquals(middle.left, car.left);
        assertEquals(middle.right, car.right);
        assertTrue(middle.width() > 0 && middle.height() > 0);
        assertTrue(bounds(medium, R.id.widget_range).right <= middle.left);
        assertTrue(middle.right <= bounds(medium, R.id.widget_energy).left);
        assertEquals("剩余续航", ((TextView) medium.findViewById(R.id.widget_caption)).getText().toString());
        assertEquals("42%", ((TextView) medium.findViewById(R.id.widget_energy_soc)).getText().toString());
        assertTrue(car.height() <= dp(82));
    }

    @Test
    public void largeHybridKeepsFuelInTheEnergyColumnAboveTheMap() throws Exception {
        for (int height : new int[] {230, 330, 520}) {
            View view = render(6, 322, height, "reev", true);
            assertEquals("1025 km", ((TextView) view.findViewById(R.id.widget_range)).getText().toString());
            assertEquals("电 175 · 油 850", ((TextView) view.findViewById(R.id.widget_caption)).getText().toString());
            assertEquals("油量 65%", ((TextView) view.findViewById(R.id.widget_energy_fuel)).getText().toString());
            Rect oil = bounds(view, R.id.widget_energy_fuel);
            Rect charge = bounds(view, R.id.widget_energy_charge);
            assertTrue(oil.height() > 0 && charge.height() > 0);
            assertTrue(bounds(view, R.id.widget_energy_soc).bottom <= oil.top);
            assertTrue(oil.bottom <= charge.top);
            assertTrue(charge.bottom <= bounds(view, R.id.widget_reading).bottom);
            assertTrue(charge.bottom < bounds(view, R.id.widget_map_pin).top);
        }
    }

    @Test
    public void realAndLegacyMapsKeepMarkerAndLandmarkTogether() throws Exception {
        for (String source : new String[] {"snapshot", "wide-snapshot"}) {
            for (int height : new int[] {230, 320, 520}) {
                View view = render(6, 330, height, source, true);
                android.widget.ImageView roads = view.findViewById(R.id.widget_roads);
                assertEquals(View.VISIBLE, roads.getVisibility());
                assertEquals(View.GONE, view.findViewById(R.id.widget_map_pin).getVisibility());
                assertEquals(View.GONE, view.findViewById(R.id.widget_demo_roads).getVisibility());
                assertTrue(roads.getDrawable() instanceof android.graphics.drawable.BitmapDrawable);
                Bitmap image = ((android.graphics.drawable.BitmapDrawable) roads.getDrawable()).getBitmap();
                int w = image.getWidth(), h = image.getHeight();
                assertEquals((float) roads.getWidth() / roads.getHeight(), (float) w / h, .025f);
                int[] pixels = new int[w * h];
                image.getPixels(pixels, 0, w, 0, 0, w, h);
                int index = 0;
                while (index < pixels.length && pixels[index] != 0xffff00ff) index++;
                assertTrue("real marker retained", index < pixels.length);
                int x = index % w, y = index / w;
                assertEquals(.74f * w, x, 1f);
                assertEquals(.60f * h, y, 1f);
                assertEquals(0xffff8800, image.getPixel(x + 6, y + 3));
            }
            View revoked = render(6, 330, 280, source, false);
            assertEquals(View.GONE, revoked.findViewById(R.id.widget_map).getVisibility());
            assertEquals(View.GONE, revoked.findViewById(R.id.widget_location).getVisibility());
            assertNull(revoked.findViewById(R.id.widget_roads));
        }
    }

    @Test
    public void unavailableMapKeepsLocationEntryWithoutDrawingDemoRoads() throws Exception {
        View view = render(6, 330, 280, "no-snapshot", true);
        assertEquals(View.VISIBLE, view.findViewById(R.id.widget_location).getVisibility());
        assertEquals("在 App 中查看", ((TextView) view.findViewById(R.id.widget_place_description)).getText().toString());
        assertNull(view.findViewById(R.id.widget_demo_roads));
        assertNull(view.findViewById(R.id.widget_map_pin));
    }

    @Test
    public void compactOrUnauthorizedCardsOmitMap() throws Exception {
        for (int height : new int[] {205, 320}) {
            View view = render(6, 296, height, "light", height < 250);
            assertEquals(View.GONE, view.findViewById(R.id.widget_map).getVisibility());
        }
    }
}
