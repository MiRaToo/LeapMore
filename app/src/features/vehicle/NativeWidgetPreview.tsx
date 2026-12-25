import { useEffect, useState } from 'react';
import { focusManager } from '@tanstack/react-query';
import { widgetBridge, type WidgetImage, type WidgetRender } from '../../platform/widgets';

// Render only the current request. Keep the preceding frame during a slider drag,
// never between different vehicles, permission scopes or widget families.
export function NativeWidgetPreview({ options, space }: { options: WidgetRender; space: number }) {
  const [frame, setFrame] = useState<WidgetImage>();
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const request = JSON.stringify(options);
  useEffect(() => focusManager.subscribe(active => { if (active) refresh(n => n + 1); }), []);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const result = await widgetBridge.preview(JSON.parse(request));
        if (!active) return;
        if (!result?.image?.startsWith('data:image/png;base64,') || !(result.width > 0 && result.height > 0)) throw Error();
        setFrame(result);
        setFailed(false);
      } catch {
        if (active) { setFrame(undefined); setFailed(true); }
      }
    }, 85);
    return () => { active = false; window.clearTimeout(timer); };
  }, [request, revision]);
  const { width, height } = frame ?? options;
  const displayWidth = Math.min(space, width);
  return <div className="widget-native">
    {failed ? <button className="link" type="button" onClick={() => { setFailed(false); refresh(n => n + 1); }}>预览加载失败，点此重试</button> :
      <div className="widget-frame" style={{ width: displayWidth, height: displayWidth * height / width }}>
        {frame ? <img src={frame.image} alt="桌面预览" draggable={false} /> : <span className="tiny muted">正在生成预览…</span>}
      </div>}
    {frame && !options.custom && <small>{frame.actual ? '桌面尺寸' : '参考尺寸'} · {Math.round(width)} × {Math.round(height)}</small>}
  </div>;
}

export function WidgetScale({ scale, change, save }: {
  scale: number; change: (value: number) => void; save: (value: number) => void;
}) {
  // Commit once after dragging instead of scheduling a desktop refresh per frame.
  useEffect(() => {
    const timer = window.setTimeout(() => save(scale), 350);
    return () => window.clearTimeout(timer);
  }, [save, scale]);
  const percent = Math.round(scale * 100);
  return <div className="widget-scale">
    <label htmlFor="widget-scale">上半部分缩放</label>
    <output htmlFor="widget-scale">{percent}%</output>
    <button type="button" className="link" disabled={percent === 100} onClick={() => { change(1); save(1); }}>重置</button>
    <input type="range" min="85" max="115" step="5" id="widget-scale" value={percent}
      aria-valuetext={percent + '%'} onChange={e => change(Number(e.target.value) / 100)}
      onPointerUp={e => save(Number(e.currentTarget.value) / 100)} onBlur={() => save(scale)} />
  </div>;
}
