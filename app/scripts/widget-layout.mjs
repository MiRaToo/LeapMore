import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import sizes from '../src/data/widgetLayout.json' with { type: 'json' };

// Emit typed values at sync time. No files or JSON need to be loaded by a widget.
export function writeWidgetLayout(platform) {
  const swift = platform === 'ios', java = platform === 'android';
  const path = swift ? 'ios/App/LeapWidget/WidgetLayout.swift' : java ?
    'android/app/src/main/java/com/leapmore/app/WidgetLayout.java' :
    'openharmony/entry/src/main/ets/widget/WidgetLayout.ets';
  const fields = ['side', 'contentSide', 'top', 'range', 'badge', 'icon', 'actionHeight', 'label'];
  const code = ['// Generated from src/data/widgetLayout.json by scripts/widget-layout.mjs.'];
  const reserve = sizes.fontReserve;
  if (swift) {
    code.push('struct WidgetLayout {', '    let tier: Int', '    let tight: Bool',
      '    let ' + fields.join(', ') + ': CGFloat',
      '    init(small: Bool, large: Bool, width: CGFloat, height: CGFloat, fontScale: CGFloat) {',
      '        let extra = max(0, min(' + reserve.maxScale + ', fontScale) - 1)');
    code.splice(1, 0, 'import CoreGraphics');
  } else if (java) {
    code.push('package com.leapmore.app;', 'final class WidgetLayout {',
      '    final int tier, ' + fields.join(', ') + ';', '    final boolean tight;',
      '    WidgetLayout(int family, float width, float height, float fontScale) {',
      '        boolean small = family == 2, large = family == 6;',
      '        float extra = Math.max(0, Math.min(' + reserve.maxScale + 'f, fontScale) - 1);');
  } else {
    code.push('export class WidgetLayout {', '    tight: boolean;', ...['tier', ...fields].map(k => '    ' + k + ': number;'),
      '    constructor(family: number, width: number, height: number, fontScale: number) {',
      '        const small = family === 2, large = family === 4;',
      '        const extra = Math.max(0, Math.min(' + reserve.maxScale + ', fontScale) - 1);');
  }
  const local = swift ? 'let' : java ? 'float' : 'const';
  const member = swift ? 'self.' : 'this.';
  code.push('        ' + local + ' w = width - ' + reserve.width + ' * extra;',
    '        ' + local + ' h = height - ' + reserve.height + ' * extra;',
    '        ' + member + 'tight = h < ' + sizes.shortMedium.height + ';');
  for (const family of ['small', 'large', 'medium']) {
    const [compact, standard, roomy] = sizes[family];
    const fits = row => '(w >= ' + row.width + ' && h >= ' + row.height + ')';
    code.push('        ' + (family === 'small' ? 'if (small)' : family === 'large' ? '} else if (large)' : '} else') + ' {',
      '            ' + member + 'tier = ' + fits(roomy) + ' ? 2 : ' + fits(standard) + ' ? 1 : 0;');
    for (const key of fields) {
      const short = family === 'medium' ? member + 'tight ? ' + sizes.shortMedium[key] + ' : ' : '';
      code.push('            ' + member + key + ' = ' + short + member + 'tier == 2 ? ' + roomy[key] +
        ' : ' + member + 'tier == 1 ? ' + standard[key] + ' : ' + compact[key] + ';');
    }
  }
  code.push('        }', '    }', '}', '');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, code.join('\n'));
}
