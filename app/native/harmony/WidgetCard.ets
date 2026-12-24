import { WidgetLayout } from './WidgetLayout';

const binding = new LocalStorage();

@Entry(binding)
@Component
struct WidgetCard {
  @LocalStorageProp('dimension') @Watch('refreshLayout') dimension: number = 2;
  @LocalStorageProp('fontScale') @Watch('refreshLayout') fontScale: number = 1;
  @LocalStorageProp('vehicleName') vehicleName: string = '';
  @LocalStorageProp('vehicleArt') vehicleArt: string = '';
  @LocalStorageProp('simulated') simulated: boolean = false;
  @LocalStorageProp('canLocate') canLocate: boolean = false;
  @LocalStorageProp('reportTime') reportTime: string = '';
  @LocalStorageProp('tireBars') tireBars: string[] = [];
  @LocalStorageProp('tireAlert') tireAlert: boolean = false;
  @LocalStorageProp('range') rangeValue: string = '— km';
  @LocalStorageProp('electricRange') electricRange: string = '';
  @LocalStorageProp('fuelRange') fuelRange: string = '';
  @LocalStorageProp('rangeLabel') rangeLabel: string = '续航';
  @LocalStorageProp('soc') soc: string = '—';
  @LocalStorageProp('fuel') fuel: string = '';
  @LocalStorageProp('charging') charging: string = '状态未知';
  @LocalStorageProp('chargeStatus') chargeStatus: string = '';
  @LocalStorageProp('state') state: string = '待同步';
  @LocalStorageProp('stale') stale: boolean = true;
  @LocalStorageProp('sentry') sentry: boolean = false;
  @LocalStorageProp('power') power: string = '';
  @LocalStorageProp('locked') locked: string = '—';
  @LocalStorageProp('inside') inside: string = '—';
  @LocalStorageProp('odometer') odometer: string = '';
  @LocalStorageProp('colorScheme') colorScheme: string = '';
  @LocalStorageProp('lockAction') lockAction: string = '解锁';
  @LocalStorageProp('climateOn') climateOn: boolean = false;
  @LocalStorageProp('trunkOpen') trunkOpen: boolean = false;
  @LocalStorageProp('canLock') canLock: boolean = false;
  @LocalStorageProp('canControl') canControl: boolean = false;
  @LocalStorageProp('canTrunk') canTrunk: boolean = false;
  @LocalStorageProp('canFind') canFind: boolean = false;
  @LocalStorageProp('directTarget') directTarget: string = '';
  @LocalStorageProp('directFeedback') directFeedback: string = '';
  @LocalStorageProp('directLock') directLock: string = '';
  @LocalStorageProp('directClimate') directClimate: string = '';
  @LocalStorageProp('directTrunk') directTrunk: string = '';
  @LocalStorageProp('directFind') directFind: string = '';

  private measuredWidth: number = 0;
  private measuredHeight: number = 0;
  @State private metrics: WidgetLayout = this.selectLayout();

  // The first frame uses typical card dimensions. The root's onSizeChange
  // supplies the actual form size in vp, independent of launcher position.
  private selectLayout(): WidgetLayout {
    const width = this.measuredWidth || (this.small ? 156 : 328);
    const height = this.measuredHeight || (this.large ? 328 : 156);
    return new WidgetLayout(this.dimension, width, height, this.fontScale);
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

  private get small(): boolean { return this.dimension === 2; }
  private get large(): boolean { return this.dimension === 4; }
  private get hasArt(): boolean { return this.vehicleArt === 'c10' || this.vehicleArt === 'b10'; }
  private get showTime(): boolean {
    return !this.small && !this.metrics.tight && !(this.compact && this.sentry) && !!this.reportTime && !this.directFeedback;
  }
  private get demoMap(): boolean { return this.large && this.canLocate && this.simulated; }
  private get hasPressure(): boolean { return this.tireAlert || this.tireBars.length > 0; }
  private get compact(): boolean { return this.metrics.tier === 0; }
  private get splitRange(): boolean { return !this.small && !!this.electricRange && !!this.fuelRange; }
  private get detailLabel(): number { return this.compact ? 10 : this.metrics.tier === 2 ? 12 : 11; }
  private get detailValue(): number { return this.compact ? 12 : this.metrics.tier === 2 ? 16 : 14; }
  private get socSize(): number {
    if (this.large) return this.splitRange ? 11 : 13;
    return this.small ? (this.compact ? 12 : 14) : (this.compact ? 14 : 16);
  }
  private get rangeSize(): number {
    if (!this.large) return this.metrics.range;
    if (this.splitRange) return this.compact ? 14 : this.metrics.tier === 2 ? 19 : 17;
    return Math.min(this.metrics.range, this.metrics.tight ? 20 : this.compact ? 24 : this.metrics.tier === 2 ? 32 : 28);
  }
  private get carHeight(): number { return this.compact ? 56 : this.metrics.tier === 2 ? 82 : 70; }
  private get actionGap(): number { return this.small ? 3 : this.metrics.tight ? 1 : 2; }
  private get titleSize(): number { return this.small ? (this.compact ? 11 : 12) : this.compact ? 12 : this.large ? 15 : 13; }
  private get dark(): boolean { return this.colorScheme === 'dark'; }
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
  private get chargeActive(): boolean { return this.chargeStatus === 'charging' || this.chargeStatus === 'done'; }
  private get chargeInk(): Resource { return this.chargeActive ? this.accent : this.chargeStatus === 'plugged' ? this.ink : this.muted; }

  private open(action: string): void {
    postCardAction(this, { action: 'router', abilityName: 'EntryAbility', params: { leapWidgetAction: action } });
  }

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
        if (!enabled) return;
        if (direct && this.directTarget) postCardAction(this, { action: 'message',
          params: { slot: key, command: direct, target: this.directTarget } });
        else this.open(key);
      })
  }

  @Builder distance(value: string, label: string) {
    Text(value.endsWith(' km') ? value.substring(0, value.length - 3).trim() : value)
      .fontColor(this.ink).fontWeight(FontWeight.Bold).fontSize(this.rangeSize)
      .minFontSize(this.large && this.splitRange ? 10 : 13).maxFontSize(this.rangeSize).maxLines(1).flexShrink(1)
      .accessibilityText(label + ' ' + value)
    if (value.endsWith(' km')) {
      Text('km').fontSize(this.small || (this.large && this.splitRange) ? 9 : this.large ? 11 : 12)
        .margin({ bottom: this.large ? 0 : this.small ? 3 : 5 }).fontColor(this.muted).accessibilityLevel('no')
    }
  }

  @Builder socText() {
    Text(this.soc).fontSize(this.socSize).minFontSize(9).maxFontSize(this.socSize)
      .flexShrink(1).fontWeight(FontWeight.Medium).fontColor(this.ink).maxLines(1).accessibilityText('电量 ' + this.soc)
  }

  @Builder energy() {
    Row({ space: this.splitRange ? 2 : 4 }) {
      // A combined extended-range estimate isn't an electric-only distance.
      if (!this.fuel || this.splitRange) {
        this.icon($r('app.media.widget_icon_bolt'), this.electricInk, this.splitRange ? 13 : 17)
      }
      this.distance(this.splitRange ? this.electricRange : this.rangeValue, this.splitRange ? '纯电续航' : this.rangeLabel)
      this.socText()
      if (this.splitRange) {
        Image($r('app.media.widget_icon_drop')).width(13).height(13).margin({ left: this.compact ? 1 : 3 })
          .fillColor(this.fuelInk).objectFit(ImageFit.Contain).accessibilityLevel('no')
        this.distance(this.fuelRange, '燃油续航')
      }
    }.width('100%').layoutWeight(1).constraintSize({ maxHeight: this.rangeSize * 1.25 })
  }

  @Builder charge() {
    Text(this.power || this.charging).fontSize(this.small ? this.detailLabel + 1 : 11).minFontSize(8).maxFontSize(this.small ? this.detailLabel + 1 : 11)
      .flexShrink(1).fontColor(this.chargeInk).maxLines(1).accessibilityText(this.charging + ' ' + this.power)
  }

  @Builder sentryBadge() {
    Row({ space: 3 }) {
      Row() {}.width(5).height(5).borderRadius(3).backgroundColor(this.sentryInk).accessibilityLevel('no')
      Text('哨兵模式').fontSize(this.small ? 9 : 11).fontColor(this.sentryInk).fontWeight(FontWeight.Medium).maxLines(1)
    }
  }

  @Builder header() {
    Row({ space: this.small ? 3 : 5 }) {
      if (!this.small || !this.directFeedback || this.directFeedback.length <= 6) {
        Text(this.vehicleName || 'LeapMore').layoutWeight(1).maxLines(1).fontSize(this.titleSize)
          .minFontSize(9).maxFontSize(this.titleSize).fontWeight(FontWeight.Medium).fontColor(this.ink)
      }
      if (!this.large && this.showTime) {
        this.timestamp()
      }
      if (this.sentry) { this.sentryBadge() }
      if (!this.small || !this.sentry || this.state !== '已驻车' || this.directFeedback) {
        Row() {}.width(5).height(5).borderRadius(3).accessibilityLevel('no')
          .backgroundColor(!this.stale && (this.state === '已驻车' || this.state === '行驶中') ? this.accent : this.muted)
        Text(this.state).layoutWeight(this.directFeedback ? 3 : 0).fontColor(this.directFeedback ? this.ink : this.muted)
          .fontSize(this.small ? 9 : 11).minFontSize(8).maxFontSize(this.small ? 9 : 11).maxLines(this.directFeedback ? 2 : 1)
      }
      if (this.large && this.showTime) {
        this.timestamp()
      }
    }.width('100%')
  }

  @Builder timestamp() {
    Text(this.reportTime + (this.compact ? '' : ' 更新')).fontColor(this.muted).fontSize(10)
      .maxLines(1).accessibilityText('车况上报时间 ' + this.reportTime)
  }

  @Builder vehicleImage(width: string) {
    Image(this.vehicleArt === 'c10' ? $r('app.media.widget_vehicle_c10') : $r('app.media.widget_vehicle_b10'))
      .width(width).height('100%').objectFit(ImageFit.Contain).accessibilityLevel('no')
  }

  @Builder compactOverview() {
    Row({ space: this.small ? 2 : 6 }) {
      Column() {
        if (this.splitRange) {
          Text('电 ' + this.electricRange.replace(' km', '') + ' · 油 ' + this.fuelRange)
            .fontSize(this.detailLabel).minFontSize(8).maxFontSize(this.detailLabel).maxLines(1).fontColor(this.muted)
            .accessibilityText('纯电续航 ' + this.electricRange + '，燃油续航 ' + this.fuelRange)
        } else {
          Text(this.rangeLabel === '续航' ? '剩余续航' : this.rangeLabel)
            .fontSize(this.detailLabel).minFontSize(8).maxFontSize(this.detailLabel).maxLines(1).fontColor(this.muted)
        }
        Row({ space: 2 }) {
          this.distance(this.rangeValue, this.rangeLabel)
        }.width('100%').layoutWeight(1).constraintSize({ maxHeight: this.rangeSize * 1.2 }).alignItems(VerticalAlign.Bottom)
      }.height('100%').layoutWeight(1).alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Center)
      // Let the readings use the full width when the launcher compresses the form.
      if (!this.small && !this.compact && this.hasArt) { this.vehicleImage('29%') }
      Column({ space: this.metrics.tight ? 1 : 4 }) {
        Row({ space: 2 }) {
          this.icon($r('app.media.widget_icon_battery'), this.soc === '—' ? this.muted : this.electricInk, this.small ? 15 : 21)
          this.socText()
        }.width('100%').justifyContent(FlexAlign.End)
        Row({ space: 2 }) {
          this.icon($r('app.media.widget_icon_plug'), this.chargeInk, this.small ? 11 : 14)
          this.charge()
        }.width('100%').justifyContent(FlexAlign.End)
      }.width(this.small ? '46%' : '30%').alignItems(HorizontalAlign.End)
    }.width('100%').layoutWeight(1)
  }

  @Builder largeOverview() {
    Row({ space: 6 }) {
      Column({ space: this.metrics.tight ? 0 : this.compact ? 1 : 3 }) {
        this.energy()
        Row({ space: this.compact ? 4 : 7 }) {
          if (this.splitRange) {
            Text((this.rangeLabel === '剩余续航' || this.rangeLabel === '续航' ? '总' : this.rangeLabel) + ' ' + this.rangeValue)
              .fontSize(11).minFontSize(8).maxFontSize(11).fontColor(this.muted).maxLines(1)
              .accessibilityText('总续航 ' + this.rangeValue)
          } else if (this.rangeLabel !== '剩余续航' && this.rangeLabel !== '续航') {
            Text(this.rangeLabel).fontSize(10).fontColor(this.muted).maxLines(1)
          }
          this.charge()
        }.width('100%')
      }.height('100%').layoutWeight(1).alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Center)
      if (this.hasArt) { this.vehicleImage(this.splitRange ? '42%' : '46%') }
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
      Text(this.tireAlert ? '胎压异常 · bar' : '胎压 · bar').fontSize(this.detailLabel)
        .fontColor(this.tireAlert ? this.sentryInk : this.muted).maxLines(1)
      Row({ space: 4 }) {
        this.pressure('左前', this.tireBars[0])
        this.pressure('右前', this.tireBars[1])
      }.width('100%')
      Row({ space: 4 }) {
        this.pressure('左后', this.tireBars[2])
        this.pressure('右后', this.tireBars[3])
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder readings() {
    Column({ space: this.demoMap ? (this.compact ? 1 : 4) : this.compact ? 4 : 7 }) {
      this.metric('车门', this.locked === '锁状态未知' ? '—' : this.locked)
      this.metric('车内温度', this.inside)
      if (this.odometer) { this.metric('总里程', this.odometer) }
      if (this.fuel) { this.metric('油量', this.fuel) }
    }.width('100%')
  }

  @Builder exampleRoads() {
    Image(this.dark ? $r('app.media.widget_roads_dark') : $r('app.media.widget_roads_light'))
      .width('100%').height('100%').objectFit(ImageFit.Cover).accessibilityLevel('no')
    Row() {}.width('100%').height('100%').opacity(0.95).accessibilityLevel('no')
      .linearGradient({ direction: GradientDirection.Right,
        colors: [[this.overviewColor, 0], [this.overviewColor, 0.43], [Color.Transparent, 0.76]] })
    Row() {}.width('100%').height('24%').accessibilityLevel('no')
      .linearGradient({ direction: GradientDirection.Bottom,
        colors: [[this.overviewColor, 0], [Color.Transparent, 1]] })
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
      .accessibilityGroup(true).accessibilityText('查看车辆演示位置，世纪公园').onClick(() => this.open('location'))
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
            Column() { this.largeOverview() }.width('100%').height(this.carHeight)
            this.details()
          } else {
            this.compactOverview()
          }
        }.width('100%').height('100%')
          .padding({ left: this.metrics.side, right: this.metrics.side,
            top: this.metrics.tight ? 2 : this.compact ? 6 : 9,
            bottom: this.metrics.tight ? 1 : this.compact ? 3 : 5 })
      }.width('100%').layoutWeight(1).backgroundColor(this.overviewColor)
        .borderRadius({ topLeft: 23, topRight: 23 }).clip(true)
      Row() {
        this.action(this.lockAction, 'lock', this.directLock, this.lockAction === '上锁' ? $r('app.media.widget_icon_lock') : $r('app.media.widget_icon_unlock'), this.canLock, this.lockAction === '上锁')
        this.action('空调', 'climate', this.directClimate, $r('app.media.widget_icon_fan'), this.canControl, this.climateOn)
        if (!this.small) {
          this.action('后备箱', 'trunk', this.directTrunk, this.trunkOpen ? $r('app.media.widget_icon_tailgate_open') : $r('app.media.widget_icon_tailgate'), this.canTrunk, this.trunkOpen)
          this.action('寻车', 'find', this.directFind, $r('app.media.widget_icon_find'), this.canFind, false)
        }
      }.width('100%').height(this.metrics.actionHeight).backgroundColor(this.surface)
        .borderRadius({ bottomLeft: 23, bottomRight: 23 }).clip(true)
        .padding({ left: this.metrics.side, right: this.metrics.side })
    }.width('100%').height('100%').alignItems(HorizontalAlign.Start)
      .onSizeChange((_old: SizeOptions, size: SizeOptions) => this.resize(size))
      .backgroundColor(this.surface).borderRadius(23).clip(true).onClick(() => this.open('open'))
  }
}
