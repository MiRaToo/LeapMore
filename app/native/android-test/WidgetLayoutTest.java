package com.leapmore.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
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
                assertNull(view.findViewById(R.id.widget_car));
                TextView range = view.findViewById(R.id.widget_range);
                assertEquals("195 km", range.getText().toString());
                assertEquals(0, range.getLayout().getEllipsisCount(0));
                assertTrue(range.getHeight() >= range.getLayout().getHeight());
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
    public void onlyLargeCardsShowMetrics() throws Exception {
        assertEquals(View.VISIBLE, render(6, 368, 254, "light", true).findViewById(R.id.widget_metrics).getVisibility());
        assertEquals(View.GONE, render(4, 368, 254, "light", true).findViewById(R.id.widget_metrics).getVisibility());
        assertEquals(View.GONE, render(4, 368, 156, "light", true).findViewById(R.id.widget_metrics).getVisibility());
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
