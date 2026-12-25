package com.leapmore.app;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Path;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.SizeF;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.RemoteViews;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.ByteArrayOutputStream;
import java.util.List;

/** Inflate the provider's own RemoteViews without constructing PendingIntents or changing any widgets. */
final class WidgetPreview {
    private WidgetPreview() {}

    @SuppressWarnings("deprecation")
    static SizeF portrait(Bundle options) {
        if (options == null) return null;
        if (Build.VERSION.SDK_INT >= 31) {
            List<SizeF> sizes = options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
            SizeF best = null;
            if (sizes != null) for (SizeF size : sizes) {
                if (size == null || !valid(size.getWidth(), size.getHeight())) continue;
                if (best == null || size.getHeight() > best.getHeight() ||
                        size.getHeight() == best.getHeight() && size.getWidth() < best.getWidth()) best = size;
            }
            if (best != null) return best;
        }
        int width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT,
            options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT));
        return valid(width, height) ? new SizeF(width, height) : null;
    }

    private static boolean valid(float w, float h) {
        return w >= 80 && h >= 80 && w <= 1200 && h <= 1200;
    }

    private static SizeF installed(Context context, LeapWidget provider) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null) return null;
        try {
            for (int id : manager.getAppWidgetIds(new ComponentName(context, provider.getClass()))) {
                SizeF size = portrait(manager.getAppWidgetOptions(id));
                if (size != null) return size;
            }
        } catch (SecurityException | IllegalStateException ignored) {
            // Some launchers withhold placement data. Use the reference size.
        }
        return null;
    }

    static void render(LeapWidgetPlugin plugin, PluginCall call) {
        JSObject summary = call.getObject("summary");
        boolean wide = call.getInt("columns", 4) == 5;
        LeapWidget provider = switch (call.getString("size", "")) {
            case "small" -> new LeapWidget.Small();
            case "medium" -> wide ? new LeapWidget.WideMedium() : new LeapWidget.Medium();
            case "large" -> wide ? new LeapWidget.WideLarge() : new LeapWidget.Large();
            default -> null;
        };
        if (provider == null || summary == null) { call.reject("缺少小组件参数"); return; }
        try {
            // The Activity inflater replaces framework ImageViews with AppCompatImageView.
            // RemoteViews rejects its setImageResource override. Inflate like the launcher.
            Context context = plugin.getContext().getApplicationContext();
            boolean custom = call.getBoolean("custom", false);
            SizeF placed = custom ? null : installed(context, provider);
            float w = placed == null ? call.getInt("width", 0) : placed.getWidth();
            float h = placed == null ? call.getInt("height", 0) : placed.getHeight();
            if (!valid(w, h)) { call.reject("尺寸不可用"); return; }
            if (custom) {
                Configuration config = new Configuration(context.getResources().getConfiguration());
                config.fontScale = Math.max(.85f, Math.min(1.6f, call.getFloat("fontScale", 1f)));
                context = context.createConfigurationContext(config);
            }
            Context host = context;
            RemoteViews views = new LeapWidget.Card(host, summary, true).render(provider.size(), false, w, h);
            plugin.getBridge().executeOnMainThread(() -> {
                try {
                    View view = views.apply(host, new FrameLayout(host));
                    float density = host.getResources().getDisplayMetrics().density;
                    int width = Math.round(w * density), height = Math.round(h * density);
                    view.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                                 View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
                    view.layout(0, 0, width, height);
                    float factor = Math.min(1f, 1120f / Math.max(width, height));
                    Bitmap bitmap = Bitmap.createBitmap(Math.round(width * factor), Math.round(height * factor), Bitmap.Config.ARGB_8888);
                    Canvas canvas = new Canvas(bitmap);
                    canvas.scale(factor, factor);
                    Path outline = new Path();
                    outline.addRoundRect(0, 0, width, height, 23 * density, 23 * density, Path.Direction.CW);
                    canvas.clipPath(outline);
                    view.draw(canvas);
                    plugin.getBridge().execute(() -> encode(call, bitmap, w, h, placed != null));
                } catch (RuntimeException e) { call.reject("无法绘制桌面预览"); }
            });
        } catch (RuntimeException e) { call.reject("无法读取桌面尺寸"); }
    }

    private static void encode(PluginCall call, Bitmap bitmap, float w, float h, boolean actual) {
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)) { call.reject("预览生成失败"); return; }
            JSObject result = new JSObject();
            result.put("width", (double) w);
            result.put("height", (double) h);
            result.put("actual", actual);
            result.put("image", "data:image/png;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
            call.resolve(result);
        } catch (RuntimeException e) { call.reject("预览生成失败"); }
        finally { bitmap.recycle(); }
    }
}
