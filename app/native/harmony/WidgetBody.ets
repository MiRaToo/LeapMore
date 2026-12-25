import { WidgetLayout } from './WidgetLayout';
import { WidgetValues } from './WidgetValues';

// Shared by the FormExtension and an offscreen ArkUI builder. The latter
// receives no action dispatcher and never touches form storage.
@Component
export struct WidgetBody {
  @Prop @Watch('refreshLayout') data: WidgetValues = new WidgetValues();
  initialWidth: number = 0;
  initialHeight: number = 0;
  dispatch: (key: string, direct: string) => void = () => {};

  private measuredWidth: number = 0;
  private measuredHeight: number = 0;
  @State private metrics: WidgetLayout = new WidgetLayout(2, 156, 156, 1);

  aboutToAppear(): void {
    this.measuredWidth = this.initialWidth;
    this.measuredHeight = this.initialHeight;
    this.refreshLayout();
  }

  private get upperScale(): number {
    return Number.isFinite(this.data.upperScale) ? Math.min(1.15, Math.max(0.85, this.data.upperScale)) : 1;
  }

  // Lay out within the usable upper rectangle first. The button bar and its
  // hit targets stay outside this transform, even at a larger scale.
  private get upperSize(): string { return (100 / this.upperScale) + '%'; }

  // The first frame uses typical card dimensions. The root's onSizeChange
  // supplies the actual form size in vp, independent of launcher position.
  private selectLayout(): WidgetLayout {
    const width = this.measuredWidth || (this.small ? 156 : 328);
    const height = this.measuredHeight || (this.large ? 328 : 156);
    return new WidgetLayout(this.data.dimension, width, height, this.data.fontScale);
  }

  private refreshLayout(): void {
    this.metrics = this.selectLayout();
  }

  private resize(size: SizeOptions): void {
    const width = Number(size.width), height = Number(size.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    if (width === this.measuredWidth && height === this.measuredHeight) return;
    this.measuredWidth = width;
    this.measuredHeight = height;
    const next = this.selectLayout();
    // Within one family only crossing a breakpoint changes the rule table.
    if (next.tier !== this.metrics.tier || next.tight !== this.metrics.tight) this.metrics = next;
  }

  private get small(): boolean { return this.data.dimension === 2; }
  private get large(): boolean { return this.data.dimension === 4; }
  private get hasArt(): boolean { return this.data.vehicleArt === 'c10' || this.data.vehicleArt === 'b10'; }
  private get showTime(): boolean {
    return !this.small && !this.metrics.tight && !(this.compact && this.data.sentry) && !!this.data.reportTime && !this.data.directFeedback;
  }
  private get demoMap(): boolean { return this.large && this.data.canLocate && this.data.simulated; }
  private get hasPressure(): boolean { return this.data.tireAlert || this.data.tireBars.length > 0; }
  private get compact(): boolean { return this.metrics.tier === 0; }
  private get splitRange(): boolean { return !this.small && !!this.data.electricRange && !!this.data.fuelRange; }
  private get detailLabel(): number { return this.compact ? 10 : this.metrics.tier === 2 ? 12 : 11; }
  private get detailValue(): number { return this.compact ? 12 : this.metrics.tier === 2 ? 16 : 14; }
  private get socSize(): number {
    return this.small ? (this.compact ? 12 : 14) : (this.compact ? 14 : 16);
  }
  private get rangeSize(): number { return this.metrics.range; }
  private get summaryHeight(): number { return this.compact ? 56 : this.metrics.tier === 2 ? 82 : 70; }
  private get actionGap(): number { return this.small ? 3 : this.metrics.tight ? 1 : 2; }
  private get titleSize(): number { return this.small ? (this.compact ? 11 : 12) : this.compact ? 12 : this.large ? 15 : 13; }
  private get dark(): boolean { return this.data.colorScheme === 'dark'; }
  private get surface(): Resource { return this.dark ? $r('app.color.widget_surface_dark') : $r('app.color.widget_surface_light'); }
  private get tile(): Resource { return this.dark ? $r('app.color.widget_tile_dark') : $r('app.color.widget_tile_light'); }
  private get ink(): Resource { return this.dark ? $r('app.color.widget_ink_dark') : $r('app.color.widget_ink_light'); }
  private get muted(): Resource { return this.dark ? $r('app.color.widget_muted_dark') : $r('app.color.widget_muted_light'); }
  private get accent(): Resource { return this.dark ? $r('app.color.widget_accent_dark') : $r('app.color.widget_accent_light'); }
  private get selected(): Resource { return this.dark ? $r('app.color.widget_selected_dark') : $r('app.color.widget_selected_light'); }
  private get overviewColor(): Resource { return this.dark ? $r('app.color.widget_overview_dark') : $r('app.color.widget_overview_light'); }
  private get electricInk(): Resource { return this.dark ? $r('app.color.widget_power_dark') : $r('app.color.widget_power_light'); }
  private get fuelInk(): Resource { return this.dark ? $r('app.color.widget_fuel_dark') : $r('app.color.widget_fuel_light'); }
  private get sentryInk(): Resource { return this.dark ? $r('app.color.widget_sentry_dark') : $r('app.color.widget_sentry_light'); }
  private get chargeActive(): boolean { return this.data.chargeStatus === 'charging' || this.data.chargeStatus === 'done'; }
  private get chargeInk(): Resource { return this.chargeActive ? this.accent : this.data.chargeStatus === 'plugged' ? this.ink : this.muted; }

  @Builder icon(image: Resource, tint: Resource, size: number) {
    Image(image).width(size).height(size).fillColor(tint).objectFit(ImageFit.Contain)
  }

  @Builder action(label: string, key: string, direct: string, image: Resource, enabled: boolean, active: boolean) {
    Flex({ direction: this.small ? FlexDirection.Row : FlexDirection.Column,
      justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center }) {
      Row() {
        this.icon(image, active ? this.accent : this.ink, this.metrics.icon)
      }.width(this.metrics.badge).height(this.metrics.badge).borderRadius(this.metrics.badge / 2).flexShrink(0)
        .margin({ right: this.small ? this.actionGap : 0, bottom: this.small ? 0 : this.actionGap })
        .backgroundColor(active ? this.selected : this.tile).justifyContent(FlexAlign.Center)
      Text(label).fontSize(this.metrics.label).minFontSize(8).maxFontSize(this.metrics.label)
        .constraintSize({ maxHeight: this.small ? this.metrics.badge : this.metrics.actionHeight - this.metrics.badge - this.actionGap })
        .fontWeight(FontWeight.Medium).fontColor(active ? this.accent : this.ink).maxLines(1)
    }.layoutWeight(1).height(this.metrics.actionHeight).opacity(enabled ? 1 : 0.52)
      .accessibilityGroup(true).accessibilityText(label)
      .onClick(() => {
        if (enabled) this.dispatch(key, direct);
      })
  }

  @Builder distance(value: string, label: string) {
    Text(value.endsWith(' km') ? value.substring(0, value.length - 3).trim() : value)
      .fontColor(this.ink).fontWeight(FontWeight.Bold).fontSize(this.rangeSize)
      .minFontSize(13).maxFontSize(this.rangeSize).maxLines(1).flexShrink(1)
      .accessibilityText(label + ' ' + value)
    if (value.endsWith(' km')) {
      Text('km').fontSize(this.small ? 9 : 12)
        .margin({ bottom: this.small ? 3 : 5 }).fontColor(this.muted).accessibilityLevel('no')
    }
  }

  @Builder socText() {
    Text(this.data.soc).fontSize(this.socSize).minFontSize(9).maxFontSize(this.socSize)
      .flexShrink(1).fontWeight(FontWeight.Medium).fontColor(this.ink).maxLines(1).accessibilityText('电量 ' + this.data.soc)
  }

  @Builder charge() {
    Text(this.data.power || this.data.charging).fontSize(this.small ? this.detailLabel + 1 : 11).minFontSize(8).maxFontSize(this.small ? this.detailLabel + 1 : 11)
      .flexShrink(1).fontColor(this.chargeInk).maxLines(1).accessibilityText(this.data.charging + ' ' + this.data.power)
  }

  @Builder sentryBadge() {
    Row({ space: 3 }) {
      Row() {}.width(5).height(5).borderRadius(3).backgroundColor(this.sentryInk).accessibilityLevel('no')
      Text('哨兵模式').fontSize(this.small ? 9 : 11).fontColor(this.sentryInk).fontWeight(FontWeight.Medium).maxLines(1)
    }
  }

  @Builder header() {
    Row({ space: this.small ? 3 : 5 }) {
      if (!this.small || !this.data.directFeedback || this.data.directFeedback.length <= 6) {
        Text(this.data.vehicleName || 'LeapMore').layoutWeight(1).maxLines(1).fontSize(this.titleSize)
          .minFontSize(9).maxFontSize(this.titleSize).fontWeight(FontWeight.Medium).fontColor(this.ink)
      }
      if (this.showTime) {
        this.timestamp()
      }
      if (this.data.sentry) { this.sentryBadge() }
      if (!this.small || !this.data.sentry || this.data.state !== '已驻车' || this.data.directFeedback) {
        Row() {}.width(5).height(5).borderRadius(3).accessibilityLevel('no')
          .backgroundColor(!this.data.stale && (this.data.state === '已驻车' || this.data.state === '行驶中') ? this.accent : this.muted)
        Text(this.data.state).layoutWeight(this.data.directFeedback ? 3 : 0).fontColor(this.data.directFeedback ? this.ink : this.muted)
          .fontSize(this.small ? 9 : 11).minFontSize(8).maxFontSize(this.small ? 9 : 11).maxLines(this.data.directFeedback ? 2 : 1)
      }
    }.width('100%')
  }

  @Builder timestamp() {
    Text(this.data.reportTime + (this.compact ? '' : ' 更新')).fontColor(this.muted).fontSize(10)
      .maxLines(1).accessibilityText('车况上报时间 ' + this.data.reportTime)
  }

  @Builder vehicleImage(width: string) {
    Image(this.data.vehicleArt === 'c10' ? $r('app.media.widget_vehicle_c10') : $r('app.media.widget_vehicle_b10'))
      .width(width).height('100%').objectFit(ImageFit.Contain).accessibilityLevel('no')
  }

  @Builder overview() {
    Row({ space: this.small ? 2 : 6 }) {
      Column() {
        if (this.splitRange) {
          Text('电 ' + this.data.electricRange.replace(' km', '') + ' · 油 ' + this.data.fuelRange)
            .fontSize(this.detailLabel).minFontSize(8).maxFontSize(this.detailLabel).maxLines(1).fontColor(this.muted)
            .accessibilityText('纯电续航 ' + this.data.electricRange + '，燃油续航 ' + this.data.fuelRange)
        } else {
          Text(this.data.rangeLabel === '续航' ? '剩余续航' : this.data.rangeLabel)
            .fontSize(this.detailLabel).minFontSize(8).maxFontSize(this.detailLabel).maxLines(1).fontColor(this.muted)
        }
        Row({ space: 2 }) {
          this.distance(this.data.range, this.data.rangeLabel)
        }.width('100%').layoutWeight(1).constraintSize({ maxHeight: this.rangeSize * 1.2 }).alignItems(VerticalAlign.Bottom)
      }.height('100%').layoutWeight(1).alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Center)
      // Let the readings use the full width when the launcher compresses the form.
      if (!this.small && !this.compact && this.hasArt) { this.vehicleImage('29%') }
      Column({ space: this.metrics.tight || (this.large && !!this.data.fuel) ? 1 : 4 }) {
        Row({ space: 2 }) {
          this.icon($r('app.media.widget_icon_battery'), this.data.soc === '—' ? this.muted : this.electricInk, this.small ? 15 : 21)
          this.socText()
        }.width('100%').justifyContent(FlexAlign.End)
        if (this.large && this.data.fuel) {
          Row({ space: 2 }) {
            this.icon($r('app.media.widget_icon_fuel'), this.fuelInk, 12)
            Text(this.data.fuel).fontSize(this.detailLabel).fontColor(this.muted).maxLines(1)
              .accessibilityText('油量 ' + this.data.fuel)
          }.width('100%').justifyContent(FlexAlign.End)
        }
        Row({ space: 2 }) {
          this.icon($r('app.media.widget_icon_plug'), this.chargeInk, this.small ? 11 : 14)
          this.charge()
        }.width('100%').justifyContent(FlexAlign.End)
      }.width(this.small ? '46%' : '30%').alignItems(HorizontalAlign.End)
    }.width('100%').layoutWeight(1)
  }

  @Builder pressure(label: string, value: string) {
    Row({ space: 3 }) {
      Text(label).fontSize(this.detailLabel).fontColor(this.muted).maxLines(1)
      Text(value || '—').layoutWeight(1).textAlign(TextAlign.End).fontSize(this.detailValue).minFontSize(9).maxFontSize(this.detailValue).fontWeight(FontWeight.Bold).fontColor(this.ink).maxLines(1)
    }.layoutWeight(1).accessibilityGroup(true)
  }

  @Builder metric(label: string, value: string) {
    Row({ space: 4 }) {
      Text(label).fontSize(this.detailLabel).fontColor(this.muted).maxLines(1)
      Text(value).layoutWeight(1).textAlign(TextAlign.End).fontSize(this.detailValue).minFontSize(9).maxFontSize(this.detailValue)
        .maxLines(1).fontWeight(FontWeight.Medium).fontColor(this.ink)
    }.width('100%').accessibilityGroup(true)
  }

  @Builder pressures() {
    Column({ space: this.demoMap ? (this.compact ? 2 : 4) : this.compact ? 5 : 8 }) {
      Text(this.data.tireAlert ? '胎压异常 · bar' : '胎压 · bar').fontSize(this.detailLabel)
        .fontColor(this.data.tireAlert ? this.sentryInk : this.muted).maxLines(1)
      Row({ space: 4 }) {
        this.pressure('左前', this.data.tireBars[0])
        this.pressure('右前', this.data.tireBars[1])
      }.width('100%')
      Row({ space: 4 }) {
        this.pressure('左后', this.data.tireBars[2])
        this.pressure('右后', this.data.tireBars[3])
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder readings() {
    Column({ space: this.demoMap ? (this.compact ? 1 : 4) : this.compact ? 4 : 7 }) {
      this.metric('车门', this.data.locked === '锁状态未知' ? '—' : this.data.locked)
      this.metric('车内温度', this.data.inside)
      if (this.data.odometer) { this.metric('总里程', this.data.odometer) }
    }.width('100%')
  }

  @Builder exampleRoads() {
    Image(this.dark ? $r('app.media.widget_roads_dark') : $r('app.media.widget_roads_light'))
      .width('100%').height('100%').objectFit(ImageFit.Cover).accessibilityLevel('no')
    Row() {}.width('100%').height('100%').opacity(0.95).accessibilityLevel('no')
      .linearGradient({ direction: GradientDirection.Right,
        colors: [[this.overviewColor, 0], [this.overviewColor, 0.47], [Color.Transparent, 0.76]] })
    Row() {}.width('100%').height('57%').accessibilityLevel('no')
      .linearGradient({ direction: GradientDirection.Bottom,
        colors: [[this.overviewColor, 0], [this.overviewColor, 0.46], [Color.Transparent, 1]] })
  }

  @Builder exampleLocation() {
    Column() {
      // Center within the free space below the vehicle and above the caption.
      Stack({ alignContent: Alignment.Center }) {
        Row() {}.width(36).height(36).borderRadius(18).backgroundColor('#304578A3')
        Row() {
          Image($r('app.media.widget_icon_car')).width(16).height(16).fillColor(Color.White).objectFit(ImageFit.Contain)
        }.width(26).height(26).justifyContent(FlexAlign.Center).backgroundColor('#4578A3')
          .border({ width: 1, color: Color.White, radius: 13 })
      }.width('100%').layoutWeight(1)
      Column({ space: 1 }) {
        Text('世纪公园 ›').fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.ink).maxLines(1)
        Text('演示位置').fontSize(10).fontColor(this.muted).maxLines(1)
      }.alignItems(HorizontalAlign.Start).padding({ left: 8, right: 8, top: 5, bottom: 5 })
        .margin({ bottom: 6 }).backgroundColor(this.surface).borderRadius(8)
    }.layoutWeight(1).height('100%')
      .accessibilityGroup(true).accessibilityText('查看车辆演示位置，世纪公园').onClick(() => this.dispatch('location', ''))
  }

  @Builder details() {
    Row({ space: this.compact ? 8 : 16 }) {
      if (this.demoMap) {
        Column({ space: this.compact ? 3 : 7 }) {
          if (this.hasPressure) { this.pressures() }
          this.readings()
        }.layoutWeight(1)
        this.exampleLocation()
      } else {
        if (this.hasPressure) { Column() { this.pressures() }.layoutWeight(1) }
        Column() { this.readings() }.layoutWeight(1)
      }
    }.width('100%').layoutWeight(1)
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.demoMap) { this.exampleRoads() }
        Column() {
          this.header()
          if (this.large) {
            Column() { this.overview() }.width('100%').height(this.summaryHeight)
            this.details()
          } else {
            this.overview()
          }
        }.width(this.upperSize).height(this.upperSize)
          .padding({ left: this.metrics.contentSide / this.upperScale, right: this.metrics.contentSide / this.upperScale,
            top: this.metrics.top / this.upperScale,
            bottom: (this.metrics.tight ? 1 : this.compact ? 3 : 5) / this.upperScale })
          .scale({ x: this.upperScale, y: this.upperScale, centerX: 0, centerY: 0 })
      }.width('100%').layoutWeight(1).backgroundColor(this.overviewColor)
        .borderRadius({ topLeft: 23, topRight: 23 }).clip(true)
      Row() {
        this.action(this.data.lockAction, 'lock', this.data.directLock, this.data.lockAction === '上锁' ? $r('app.media.widget_icon_lock') : $r('app.media.widget_icon_unlock'), this.data.canLock, this.data.lockAction === '上锁')
        this.action('空调', 'climate', this.data.directClimate, $r('app.media.widget_icon_fan'), this.data.canControl, this.data.climateOn)
        if (!this.small) {
          this.action('后备箱', 'trunk', this.data.directTrunk, this.data.trunkOpen ? $r('app.media.widget_icon_tailgate_open') : $r('app.media.widget_icon_tailgate'), this.data.canTrunk, this.data.trunkOpen)
          this.action('寻车', 'find', this.data.directFind, $r('app.media.widget_icon_find'), this.data.canFind, false)
        }
      }.width('100%').height(this.metrics.actionHeight).backgroundColor(this.surface)
        .borderRadius({ bottomLeft: 23, bottomRight: 23 }).clip(true)
        .padding({ left: this.metrics.side, right: this.metrics.side })
    }.width('100%').height('100%').alignItems(HorizontalAlign.Start)
      .onSizeChange((_old: SizeOptions, size: SizeOptions) => this.resize(size))
      .backgroundColor(this.surface).borderRadius(23).clip(true).onClick(() => this.dispatch('open', ''))
  }
}
