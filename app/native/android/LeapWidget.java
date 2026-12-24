package com.leapmore.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.RelativeSizeSpan;
import android.util.TypedValue;
import android.util.Log;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

public abstract class LeapWidget extends AppWidgetProvider {
    public static class Small extends LeapWidget { @Override protected int size() { return 2; } }
    public static class Medium extends LeapWidget { @Override protected int size() { return 4; } }
    public static class Large extends LeapWidget { @Override protected int size() { return 6; } }

    public static class WideMedium extends Medium {}
    public static class WideLarge extends Large {}

    protected abstract int size();

    private static LeapWidget[] providers() { return new LeapWidget[] { new Small(), new Medium(), new Large(), new WideMedium(), new WideLarge() }; }

    static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (LeapWidget provider : providers()) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, provider.getClass()));
            if (ids.length > 0) provider.onUpdate(context, manager, ids);
        }
    }

    static void publishPickerPreviews(Context context) {
        if (Build.VERSION.SDK_INT < 35) return;
        SharedPreferences storage = LeapWidgetPlugin.storage(context);
        int previewVersion = 14;
        if (storage.getInt("previewVersion", 0) == previewVersion) return;
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int category = AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN;
        try {
            JSONObject example = new JSONObject("""
                {"vehicleName":"我的 C10","range":"195 km","rangeLabel":"剩余续航","soc":"42%","state":"已驻车","canLocate":true,"charging":"未插枪",
                "chargeStatus":"unplugged","locked":"已锁","inside":"24℃","odometer":"12,345 km",
                "reportTime":"07:17","tireBars":["2.31","2.29","2.30","2.31"],
                "simulated":true,"canLock":true,"canControl":true}
                """);
            Card card = new Card(context, example, true);
            boolean published = true;
            for (LeapWidget provider : providers()) {
                ComponentName component = new ComponentName(context, provider.getClass());
                if (!manager.setWidgetPreview(component, category, card.render(provider.size(), false, 0, 0))) published = false;
            }
            if (published) storage.edit().putInt("previewVersion", previewVersion).apply();
        } catch (Exception ignored) {
            Log.w("LeapWidget", "Unable to publish widget picker previews");
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        SharedPreferences storage = LeapWidgetPlugin.storage(context);
        Card card = new Card(context, WidgetDirectReceiver.snapshot(storage), false);
        boolean stale = System.currentTimeMillis() - storage.getLong("at", 0) > 15 * 60_000;
        for (int id : ids) manager.updateAppWidget(id, renderForOptions(card, stale, manager.getAppWidgetOptions(id)));
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        SharedPreferences storage = LeapWidgetPlugin.storage(context);
        Card card = new Card(context, WidgetDirectReceiver.snapshot(storage), false);
        boolean stale = System.currentTimeMillis() - storage.getLong("at", 0) > 15 * 60_000;
        manager.updateAppWidget(id, renderForOptions(card, stale, options));
    }

    @SuppressWarnings("deprecation")
    private RemoteViews renderForOptions(Card card, boolean stale, Bundle options) {
        if (options == null) options = Bundle.EMPTY;
        if (Build.VERSION.SDK_INT >= 31) {
            ArrayList<SizeF> sizes = Build.VERSION.SDK_INT >= 33
                ? options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES, SizeF.class)
                : options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
            if (sizes != null) {
                Map<SizeF, RemoteViews> layouts = new LinkedHashMap<>();
                for (SizeF bounds : sizes) {
                    if (bounds == null || bounds.getWidth() <= 0 || bounds.getHeight() <= 0) continue;
                    layouts.computeIfAbsent(bounds, dim -> card.render(size(), stale, dim.getWidth(), dim.getHeight()));
                    if (layouts.size() == 16) break; // RemoteViews accepts at most 16 size variants.
                }
                if (!layouts.isEmpty()) return new RemoteViews(layouts);
            }
        }

        // Launchers without exact sizes report the width and height ranges for both orientations.
        int minWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int maxWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, minWidth);
        int minHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT);
        int maxHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minHeight);
        RemoteViews portrait = card.render(size(), stale, minWidth, maxHeight);
        if (minWidth == maxWidth && minHeight == maxHeight) return portrait;
        return new RemoteViews(card.render(size(), stale, maxWidth, minHeight), portrait);
    }

    static final class Card {
        private final Context context;
        private final JSONObject snapshot;
        private final boolean preview;
        private final boolean dark;
        private final int ink;
        private final int muted;
        private final int accent;
        private final int power;
        private final Bitmap map;
        private static final float PIN_X = .74f, PIN_Y = .60f;

        private static Bitmap decodeMap(JSONObject snapshot) {
            if (!snapshot.optBoolean("canLocate") || snapshot.optBoolean("simulated")) return null;
            String encoded = snapshot.optString("mapImage");
            if (encoded.isEmpty() || encoded.length() > 180000) return null;
            try {
                byte[] data = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT);
                return android.graphics.BitmapFactory.decodeByteArray(data, 0, data.length);
            } catch (IllegalArgumentException ignored) { return null; }
        }

        // The vehicle pin is already part of the raster. Crop streets and pin together,
        // using the largest viewport of the requested aspect around the original anchor.
        private Bitmap mapViewport(float width, float height) {
            int w = map.getWidth(), h = map.getHeight();
            boolean legacy = w == h; // old square snapshots marked the centre
            float x = w * (legacy ? .5f : PIN_X);
            float y = h * (legacy ? .5f : PIN_Y);
            float scale = Math.min(x / (PIN_X * width), y / (PIN_Y * height));
            int cropWidth = Math.max(1, Math.min(w, Math.round(width * scale)));
            int cropHeight = Math.max(1, Math.min(h, Math.round(height * scale)));
            int left = Math.max(0, Math.min(w - cropWidth, Math.round(x - cropWidth * PIN_X)));
            int top = Math.max(0, Math.min(h - cropHeight, Math.round(y - cropHeight * PIN_Y)));
            return Bitmap.createBitmap(map, left, top, cropWidth, cropHeight);
        }

        Card(Context context, JSONObject snapshot, boolean preview) {
            this.context = context;
            this.snapshot = snapshot;
            this.map = decodeMap(snapshot);
            this.preview = preview;
            boolean systemDark = (context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
            dark = "dark".equals(snapshot.optString("colorScheme", systemDark ? "dark" : "light"));
            ink = context.getColor(dark ? R.color.widget_ink_dark : R.color.widget_ink_light);
            muted = context.getColor(dark ? R.color.widget_muted_dark : R.color.widget_muted_light);
            accent = context.getColor(dark ? R.color.widget_accent_dark : R.color.widget_accent_light);
            power = context.getColor(dark ? R.color.widget_power_dark : R.color.widget_power_light);
        }

        private RemoteViews pending() {
            RemoteViews view = layout(R.layout.leap_widget_empty);
            background(view, R.id.widget_root, dark ? R.drawable.leap_widget_bg_dark : R.drawable.leap_widget_bg);
            background(view, R.id.widget_car, dark ? R.drawable.leap_widget_active_dark : R.drawable.leap_widget_active);
            icon(view, R.id.widget_car, R.drawable.leap_widget_icon_car, accent);
            text(view, R.id.widget_name, "LeapMore", ink);
            text(view, R.id.widget_prompt, "打开应用同步车况", muted);
            if (!preview) view.setOnClickPendingIntent(R.id.widget_root, openApp(context));
            return view;
        }

        RemoteViews render(int size, boolean stale, float width, float height) {
            String vehicle = snapshot.optString("vehicleName");
            if (vehicle.isEmpty()) return pending();
            // Launcher sizes are already dp. Scale only the text allowance, never the entire card.
            if (width <= 0) width = size == 2 ? 152 : 320;
            if (height <= 0) height = size == 6 ? 320 : 152;
            float fontScale = Math.max(1f, context.getResources().getConfiguration().fontScale);
            WidgetLayout layout = new WidgetLayout(size, width, height, fontScale);
            // A narrow cell changes the tier, never the commands offered by this provider.
            boolean small = size == 2;
            boolean large = size == 6;
            boolean showMetrics = large && height >= 206;
            boolean canLocate = showMetrics && snapshot.optBoolean("canLocate");
            boolean demo = snapshot.optBoolean("simulated");
            boolean showMap = canLocate && (demo || map != null);
            String model = snapshot.optString("vehicleArt");
            int art = "c10".equals(model) ? R.drawable.leap_widget_vehicle_c10 :
                "b10".equals(model) ? R.drawable.leap_widget_vehicle_b10 : 0;
            int detailSize = layout.tier == 0 ? 10 : layout.tier == 2 ? 16 : 14;
            boolean canControl = !stale && snapshot.optBoolean("canControl");
            boolean unlocked = "上锁".equals(snapshot.optString("lockAction"));
            boolean trunkOpen = snapshot.optBoolean("trunkOpen");
            boolean sentry = !stale && snapshot.optBoolean("sentry");
            int sentryInk = context.getColor(dark ? R.color.widget_sentry_dark : R.color.widget_sentry_light);
            String feedback = stale ? "" : snapshot.optString("directFeedback");
            String status = stale ? "缓存车况" : feedback.isEmpty() ? snapshot.optString("state") : feedback;
            String reportTime = snapshot.isNull("reportTime") ? "" : snapshot.optString("reportTime").trim();
            float bodyWidth = width - 2 * layout.side;
            boolean showStatus = !status.isEmpty() && (!sentry || !"已驻车".equals(status) || bodyWidth >= 206);
            boolean showTime = !small && !layout.tight && !(layout.tier == 0 && sentry)
                && !reportTime.isEmpty() && feedback.isEmpty() && bodyWidth >= (sentry ? 248 : 188);
            int nameSize = layout.label + (small || layout.tight ? 1 : 3);
            int statusSize = small ? layout.label - 1 : layout.label;
            int vertical = layout.tight ? 2 : small ? 3 : 4 + 2 * layout.tier;

            RemoteViews view = layout(R.layout.leap_widget);
            background(view, R.id.widget_root, dark ? R.drawable.leap_widget_bg_dark : R.drawable.leap_widget_bg);
            // Some launchers paint child backgrounds even when clipToOutline is set on the root.
            background(view, R.id.widget_panel, dark ? R.drawable.leap_widget_panel_dark : R.drawable.leap_widget_panel);
            view.setViewPadding(R.id.widget_overview, dp(layout.side), dp(vertical), dp(layout.side), dp(vertical));
            text(view, R.id.widget_name, vehicle, ink);
            text(view, R.id.widget_report_time, bodyWidth >= (sentry ? 286 : 244) ? reportTime + " 更新" : reportTime, muted);
            view.setContentDescription(R.id.widget_report_time, "车况上报时间 " + reportTime);
            visible(view, R.id.widget_report_time, showTime);
            view.setTextViewTextSize(R.id.widget_name, TypedValue.COMPLEX_UNIT_DIP, nameSize);
            view.setTextViewTextSize(R.id.widget_sentry, TypedValue.COMPLEX_UNIT_DIP, statusSize);
            view.setTextViewTextSize(R.id.widget_status, TypedValue.COMPLEX_UNIT_DIP, statusSize);
            view.setTextViewTextSize(R.id.widget_report_time, TypedValue.COMPLEX_UNIT_DIP, layout.label);
            text(view, R.id.widget_status, status, muted);
            visible(view, R.id.widget_status, showStatus);
            visible(view, R.id.widget_status_dot, showStatus);
            view.setTextColor(R.id.widget_status_dot, "已驻车".equals(status) || "行驶中".equals(status) ? power : muted);
            visible(view, R.id.widget_sentry, sentry);
            view.setTextColor(R.id.widget_sentry, sentryInk);

            // A tiny cell must keep the range and charge state legible before reserving space for art.
            if (!large && bodyWidth < 232) art = 0;
            boolean splitReading = art != 0 || showMap;
            visible(view, R.id.widget_vehicle_slot, splitReading);
            visible(view, R.id.widget_vehicle, art != 0);
            if (art != 0) view.setImageViewResource(R.id.widget_vehicle, art);
            // Match the readout/car and readout/details weights in leap_widget.xml.
            float available = height - layout.actionHeight - 2 * vertical - nameSize * 1.25f;
            visible(view, R.id.widget_energy, !large);
            visible(view, R.id.widget_caption, !large);
            visible(view, R.id.widget_soc, large);
            visible(view, R.id.widget_charge_side, large);
            if (large) {
                largeReadings(view, layout, splitReading ? 16 + (bodyWidth - 16) * 5 / 9 : bodyWidth,
                    showMetrics ? (available - 4) / 2.8f : available);
            } else {
                // 16dp base per text column. Remaining width follows the XML weights.
                float unit = (bodyWidth - 32) / (splitReading ? 13 : 9);
                summary(view, layout, 16 + unit * 5, 16 + unit * 4, available, small);
            }
            visible(view, R.id.widget_details, showMetrics);
            visible(view, R.id.widget_map, showMap);
            view.removeAllViews(R.id.widget_map);
            if (showMap) {
                RemoteViews backdrop = layout(R.layout.leap_widget_map);
                visible(backdrop, R.id.widget_demo_roads, demo);
                visible(backdrop, R.id.widget_map_pin, demo);
                visible(backdrop, R.id.widget_roads, !demo);
                if (demo) backdrop.setImageViewResource(R.id.widget_demo_roads,
                    dark ? R.drawable.leap_widget_roads_dark : R.drawable.leap_widget_roads_light);
                else backdrop.setImageViewBitmap(R.id.widget_roads, mapViewport(width, height - layout.actionHeight));
                int overview = context.getColor(dark ? R.color.widget_overview_dark : R.color.widget_overview_light);
                backdrop.setInt(R.id.widget_map_shade, "setColorFilter", overview);
                backdrop.setInt(R.id.widget_header_shade, "setColorFilter", overview);
                view.addView(R.id.widget_map, backdrop);
            }
            // Only the open area below the car opens the map. The rest still opens the app.
            visible(view, R.id.widget_location, canLocate);
            if (!preview) view.setOnClickPendingIntent(R.id.widget_location, canLocate ? openLocation(context) : null);
            if (canLocate) {
                background(view, R.id.widget_place, dark ? R.drawable.leap_widget_action_dark : R.drawable.leap_widget_action);
                view.setTextViewTextSize(R.id.widget_place_name, TypedValue.COMPLEX_UNIT_DIP, layout.label);
                view.setTextViewTextSize(R.id.widget_place_description, TypedValue.COMPLEX_UNIT_DIP, layout.label - 1);
                text(view, R.id.widget_place_name, demo ? "世纪公园  ›" : map != null ? "高德地图  ›" : "车辆位置  ›", ink);
                visible(view, R.id.widget_place_description, map == null);
                text(view, R.id.widget_place_description, demo ? "演示位置" : "在 App 中查看", muted);
            }
            visible(view, R.id.widget_metrics, showMetrics);
            view.removeAllViews(R.id.widget_metrics);
            if (showMetrics) {
                JSONArray bars = snapshot.optJSONArray("tireBars");
                boolean alert = snapshot.optBoolean("tireAlert");
                if (alert || (bars != null && bars.length() > 0)) {
                    view.addView(R.id.widget_metrics, pressures(bars, alert, sentryInk, layout.label));
                }
                String locked = snapshot.optString("locked");
                view.addView(R.id.widget_metrics, metric("车门", locked.equals("已锁") || locked.equals("未锁") ? locked : "—", detailSize));
                view.addView(R.id.widget_metrics, metric("车温", withSmallUnit(snapshot.optString("inside", "—℃"), "℃"), detailSize));
                String distance = snapshot.optString("odometer");
                if (!distance.isEmpty()) view.addView(R.id.widget_metrics, metric("里程", withSmallUnit(distance, " km"), detailSize));
            }

            if (!preview) view.setOnClickPendingIntent(R.id.widget_root, openApp(context));
            int count = small ? 2 : 4;
            int inset = Math.max(0, Math.min(layout.side, (int) ((width - count * 48) / 2)));
            view.setViewPadding(R.id.widget_actions, dp(inset), 0, dp(inset), 0);
            int buttonWidth = (int) ((width - 2 * inset) / count);
            view.removeAllViews(R.id.widget_actions);
            view.addView(R.id.widget_actions, action(layout, small, buttonWidth, unlocked ? "上锁" : "解锁", "lock",
                unlocked ? R.drawable.leap_widget_icon_lock : R.drawable.leap_widget_icon_unlock, !stale && snapshot.optBoolean("canLock"), unlocked));
            view.addView(R.id.widget_actions, action(layout, small, buttonWidth, "空调", "climate", R.drawable.leap_widget_icon_fan, canControl, snapshot.optBoolean("climateOn")));
            if (!small) {
                view.addView(R.id.widget_actions, action(layout, false, buttonWidth, "后备箱", "trunk",
                    trunkOpen ? R.drawable.leap_widget_icon_tailgate_open : R.drawable.leap_widget_icon_tailgate,
                    !stale && snapshot.optBoolean("canTrunk", canControl), trunkOpen));
                view.addView(R.id.widget_actions, action(layout, false, buttonWidth, "寻车", "find", R.drawable.leap_widget_icon_find,
                    !stale && snapshot.optBoolean("canFind", canControl), false));
            }
            return view;
        }

        private void summary(RemoteViews view, WidgetLayout layout, float left, float right, float height, boolean small) {
            String total = snapshot.optString("range", "— km");
            String electric = snapshot.optString("electricRange").trim();
            String fuel = snapshot.optString("fuelRange").trim();
            String caption = snapshot.optString("rangeLabel", "剩余续航");
            if (caption.isEmpty() || "续航".equals(caption)) caption = "剩余续航";
            if (!small && electric.endsWith(" km") && fuel.endsWith(" km")) {
                caption = "电 " + electric.replace(" km", "") + " · 油 " + fuel.replace(" km", "");
            }
            int label = height < 42 || right < 65 ? 9 : layout.label;
            int number = (int) Math.min(layout.range, Math.min((left - 2) / rangeUnits(total), (height - label * 1.3f) / 1.23f));
            visible(view, R.id.widget_bolt, false);
            visible(view, R.id.widget_fuel_inline, false);
            visible(view, R.id.widget_fuel_below, false);
            text(view, R.id.widget_caption, caption, muted);
            view.setTextViewTextSize(R.id.widget_caption, TypedValue.COMPLEX_UNIT_DIP,
                Math.max(8, Math.min(label, (left - 2) / (caption.length() * .66f))));
            text(view, R.id.widget_range, withSmallUnit(total, " km"), ink);
            view.setTextViewTextSize(R.id.widget_range, TypedValue.COMPLEX_UNIT_DIP, Math.max(9, number));
            view.setContentDescription(R.id.widget_range, snapshot.optString("rangeLabel", "剩余续航") + " " + total);

            String soc = snapshot.optString("soc", "—");
            int socSize = Math.max(10, Math.min(label + (small ? 3 : 5), (int) ((right - 23) / (soc.length() * .7f))));
            visible(view, R.id.widget_energy_battery, right >= 23 + soc.length() * socSize * .7f);
            icon(view, R.id.widget_energy_battery, R.drawable.leap_widget_icon_battery, power);
            text(view, R.id.widget_energy_soc, soc, ink);
            view.setContentDescription(R.id.widget_energy_soc, "电量 " + soc);
            view.setTextViewTextSize(R.id.widget_energy_soc, TypedValue.COMPLEX_UNIT_DIP, socSize);
            String charge = snapshot.optString("charging", "状态未知");
            String kw = snapshot.optString("power");
            boolean charging = "charging".equals(snapshot.optString("chargeStatus"));
            String status = charging && !kw.isEmpty() ? kw : charge;
            visible(view, R.id.widget_energy_plug, right >= 16 + label * status.length());
            icon(view, R.id.widget_energy_plug, R.drawable.leap_widget_icon_plug, charging ? accent : muted);
            text(view, R.id.widget_energy_charge, status, charging ? accent : muted);
            view.setContentDescription(R.id.widget_energy_charge, status.equals(charge) ? charge : charge + " " + status);
            view.setTextViewTextSize(R.id.widget_energy_charge, TypedValue.COMPLEX_UNIT_DIP, label);
        }

        private void largeReadings(RemoteViews view, WidgetLayout layout, float width, float height) {
            String total = snapshot.optString("range", "— km");
            String electric = snapshot.optString("electricRange").trim();
            String fuel = snapshot.optString("fuelRange").trim();
            // Partial or older snapshots only have a combined estimate. Never infer one half.
            boolean dual = electric.matches("[0-9]+(?:[.,][0-9]+)? km") && fuel.matches("[0-9]+(?:[.,][0-9]+)? km");
            String primary = dual ? electric : total;
            String soc = snapshot.optString("soc", "—");
            int label = width < 100 || height < 50 ? 9 : layout.label;
            int socSize = Math.max(8, Math.min(label + 3, (int) (width * .14f)));
            float space = width - 17 - soc.length() * socSize * .67f;
            float paired = dual ? (space - 19) / (rangeUnits(primary) + rangeUnits(fuel)) : 0;
            boolean inline = paired >= 14;
            boolean stacked = dual && !inline;
            float numberHeight = (height - label * 1.25f - 2) / (stacked ? 2.4f : 1.2f);
            float numberWidth = inline ? paired : space / rangeUnits(primary);
            int font = Math.max(9, (int) Math.min(layout.range, Math.min(numberWidth, numberHeight)));

            visible(view, R.id.widget_bolt, dual || snapshot.optString("fuel").isEmpty());
            icon(view, R.id.widget_bolt, R.drawable.leap_widget_icon_bolt, power);
            text(view, R.id.widget_range, withSmallUnit(primary, " km"), ink);
            view.setTextViewTextSize(R.id.widget_range, TypedValue.COMPLEX_UNIT_DIP, font);
            view.setContentDescription(R.id.widget_range, (dual ? "纯电续航" : snapshot.optString("rangeLabel", "剩余续航")) + " " + primary);
            text(view, R.id.widget_soc, soc, ink);
            view.setContentDescription(R.id.widget_soc, "电量 " + soc);
            view.setTextViewTextSize(R.id.widget_soc, TypedValue.COMPLEX_UNIT_DIP, socSize);
            visible(view, R.id.widget_fuel_inline, inline);
            visible(view, R.id.widget_fuel_below, stacked);
            view.removeAllViews(R.id.widget_fuel_inline);
            view.removeAllViews(R.id.widget_fuel_below);
            if (dual) {
                RemoteViews oil = layout(R.layout.leap_widget_telemetry);
                icon(oil, R.id.widget_drop, R.drawable.leap_widget_icon_drop,
                    context.getColor(dark ? R.color.widget_fuel_dark : R.color.widget_fuel_light));
                text(oil, R.id.widget_fuel_range, withSmallUnit(fuel, " km"), ink);
                oil.setTextViewTextSize(R.id.widget_fuel_range, TypedValue.COMPLEX_UNIT_DIP, font);
                oil.setContentDescription(R.id.widget_fuel_range, "燃油续航 " + fuel);
                view.addView(inline ? R.id.widget_fuel_inline : R.id.widget_fuel_below, oil);
            }

            String charge = snapshot.optString("charging", "状态未知");
            String kw = snapshot.optString("power");
            boolean charging = "charging".equals(snapshot.optString("chargeStatus"));
            boolean hasPower = charging && !kw.isEmpty();
            boolean describePower = hasPower && width >= (dual ? 194 : 98);
            String summary = describePower ? charge + " " + kw : hasPower ? kw : charge;
            boolean brief = width < 145;
            if (dual) summary = (brief ? "总 " : "总续航 ") + total + (brief ? "  " : "   ") + summary;
            String level = snapshot.optString("fuel");
            if (!level.isEmpty()) summary += (brief ? "  油 " : "   油量 ") + level;
            text(view, R.id.widget_charge_side, summary,
                charging ? accent : muted);
            view.setTextViewTextSize(R.id.widget_charge_side, TypedValue.COMPLEX_UNIT_DIP, label);
            view.setContentDescription(R.id.widget_charge_side, hasPower && !describePower ? charge + "，" + summary : summary);
        }

        // Number width in em, including the half-size km suffix.
        private static float rangeUnits(String value) {
            return Math.max(1, value.length() - 3) * .59f + .85f;
        }

        private RemoteViews metric(String label, CharSequence value, int size) {
            RemoteViews view = layout(R.layout.leap_widget_metric);
            view.setTextViewTextSize(R.id.widget_label, TypedValue.COMPLEX_UNIT_DIP, size <= 10 ? 9 : size == 16 ? 12 : 11);
            view.setTextViewTextSize(R.id.widget_detail, TypedValue.COMPLEX_UNIT_DIP, size);
            text(view, R.id.widget_label, label, muted);
            text(view, R.id.widget_detail, value, ink);
            return view;
        }

        private RemoteViews pressures(JSONArray bars, boolean alert, int warning, int labelSize) {
            RemoteViews view = layout(R.layout.leap_widget_pressures);
            view.setTextViewTextSize(R.id.widget_label, TypedValue.COMPLEX_UNIT_DIP, labelSize);
            text(view, R.id.widget_label, alert ? "胎压异常 · bar" : "胎压 · bar", alert ? warning : muted);
            int[] wheels = { R.id.widget_front_left, R.id.widget_front_right, R.id.widget_rear_left, R.id.widget_rear_right };
            String[] names = { "左前", "右前", "左后", "右后" };
            for (int i = 0; i < wheels.length; i++) {
                String value = bars == null || bars.isNull(i) ? "" : bars.optString(i);
                text(view, wheels[i], names[i] + " " + (value.isEmpty() ? "—" : value), ink);
            }
            return view;
        }

        private RemoteViews action(WidgetLayout layout, boolean small, int width, String label,
                                   String key, int image, boolean enabled, boolean selected) {
            RemoteViews view = layout(small ? R.layout.leap_widget_action_small : R.layout.leap_widget_action);
            background(view, R.id.widget_icon, selected ?
                (dark ? R.drawable.leap_widget_circle_active_dark : R.drawable.leap_widget_circle_active) :
                (dark ? R.drawable.leap_widget_circle_dark : R.drawable.leap_widget_circle));
            int color = selected ? accent : ink;
            text(view, R.id.widget_label, label, color);
            int labelSize = small ? Math.max(8, Math.min(layout.label, (width - layout.badge - 2) / 2)) : layout.label;
            view.setTextViewTextSize(R.id.widget_label, TypedValue.COMPLEX_UNIT_DIP, labelSize);
            view.setContentDescription(R.id.widget_action, "find".equals(key) ? "鸣笛寻车" : label);
            int space = dp(layout.badge) - dp(layout.icon);
            view.setViewPadding(R.id.widget_icon, space / 2, space / 2, space - space / 2, space - space / 2);
            if (Build.VERSION.SDK_INT >= 31) {
                view.setViewLayoutHeight(R.id.widget_action, layout.actionHeight, TypedValue.COMPLEX_UNIT_DIP);
                view.setViewLayoutWidth(R.id.widget_icon, layout.badge, TypedValue.COMPLEX_UNIT_DIP);
                view.setViewLayoutHeight(R.id.widget_icon, layout.badge, TypedValue.COMPLEX_UNIT_DIP);
                icon(view, R.id.widget_icon, image, color);
            } else {
                // Older hosts can only measure wrap_content. Give the glyph its tier's intrinsic
                // size and keep the full padded row clickable, with a 48dp minimum in XML.
                int pixels = dp(layout.icon);
                Bitmap glyph = Bitmap.createBitmap(context.getResources().getDisplayMetrics(), pixels, pixels, Bitmap.Config.ARGB_8888);
                Drawable drawable = context.getDrawable(image).mutate();
                drawable.setBounds(0, 0, pixels, pixels);
                drawable.setTint(color);
                drawable.draw(new Canvas(glyph));
                view.setImageViewBitmap(R.id.widget_icon, glyph);
                int content = layout.badge + (small ? 0 : 2 + Math.round(labelSize * 1.2f));
                int extra = dp(Math.max(0, layout.actionHeight - content));
                view.setViewPadding(R.id.widget_action, 0, extra / 2, 0, extra - extra / 2);
            }
            view.setFloat(R.id.widget_action, "setAlpha", enabled ? 1f : .52f);
            String vehicle = snapshot.optString("vehicle");
            if (enabled && !preview && !vehicle.isEmpty()) {
                JSONObject actions = snapshot.optJSONObject("directActions");
                String direct = actions == null ? "" : actions.optString(key);
                String target = snapshot.optString("directTarget");
                view.setOnClickPendingIntent(R.id.widget_action, direct.isEmpty() || target.isEmpty() ?
                    control(context, key, vehicle) : WidgetDirectReceiver.tap(context, key, direct, target));
            }
            return view;
        }

        private int dp(int value) {
            return Math.round(value * context.getResources().getDisplayMetrics().density);
        }

        private RemoteViews layout(int id) { return new RemoteViews(context.getPackageName(), id); }
    }

    private static void text(RemoteViews view, int id, CharSequence label, int color) {
        view.setTextViewText(id, label);
        view.setTextColor(id, color);
    }

    private static void icon(RemoteViews view, int id, int resource, int color) {
        view.setImageViewResource(id, resource);
        view.setInt(id, "setColorFilter", color);
    }

    private static void visible(RemoteViews view, int id, boolean show) {
        view.setViewVisibility(id, show ? View.VISIBLE : View.GONE);
    }

    private static void background(RemoteViews view, int id, int resource) {
        view.setInt(id, "setBackgroundResource", resource);
    }

    private static CharSequence withSmallUnit(String value, String unit) {
        if (!value.endsWith(unit)) return value;
        SpannableString label = new SpannableString(value);
        label.setSpan(new RelativeSizeSpan(value.endsWith("℃") ? .7f : .5f), value.length() - unit.length(), value.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return label;
    }

    private static PendingIntent openApp(Context context) {
        Intent intent = new Intent(Intent.ACTION_MAIN, null, context, MainActivity.class);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent openLocation(Context context) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("com.leapmore.app://widget/action?action=location"), context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 1, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent control(Context context, String action, String vehicle) {
        Intent intent = new Intent(context, WidgetControlActivity.class);
        intent.setData(Uri.parse("leap-widget://control/" + action + "/" + Uri.encode(vehicle)));
        intent.putExtra(WidgetControlActivity.ACTION, action);
        intent.putExtra(WidgetControlActivity.VEHICLE, vehicle);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE,
            android.app.ActivityOptions.makeCustomAnimation(context, 0, 0).toBundle());
    }
}
