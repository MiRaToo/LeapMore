import { WidgetLayout } from './WidgetLayout';

const binding = new LocalStorage();

@Entry(binding)
@Component
struct WidgetCard {
  @LocalStorageProp('dimension') @Watch('refreshLayout') dimension: number = 2;
  @LocalStorageProp('fontScale') @Watch('refreshLayout') fontScale: number = 1;
  @LocalStorageProp('vehicleName') vehicleName: string = '';
  @LocalStorageProp('vehicleArt') vehicleArt: string = '';
  @LocalStorageProp('reportTime') reportTime: string = '';
  @LocalStorageProp('tireBars') tireBars: string[] = [];
  @LocalStorageProp('tireAlert') tireAlert: boolean = false;
  @LocalStorageProp('range') rangeValue: string = '— km';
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
  private get compact(): boolean { return this.metrics.tier === 0; }
  private get actionGap(): number { return this.small ? 3 : this.metrics.tight ? 1 : 2; }
  private get titleSize(): number { return this.small ? 11 : this.compact ? 12 : this.large ? 15 : 13; }
  private get dark(): boolean { return this.colorScheme === 'dark'; }
  private get surface(): Resource { return this.dark ? $r('app.color.widget_surface_dark') : $r('app.color.widget_surface_light'); }
  private get tile(): Resource { return this.dark ? $r('app.color.widget_tile_dark') : $r('app.color.widget_tile_light'); }
  private get ink(): Resource { return this.dark ? $r('app.color.widget_ink_dark') : $r('app.color.widget_ink_light'); }
  private get muted(): Resource { return this.dark ? $r('app.color.widget_muted_dark') : $r('app.color.widget_muted_light'); }
  private get accent(): Resource { return this.dark ? $r('app.color.widget_accent_dark') : $r('app.color.widget_accent_light'); }
  private get selected(): Resource { return this.dark ? $r('app.color.widget_selected_dark') : $r('app.color.widget_selected_light'); }
  private get divider(): Resource { return this.dark ? $r('app.color.widget_divider_dark') : $r('app.color.widget_divider_light'); }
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

  @Builder range() {
    Text() {
      Span(this.rangeValue.endsWith(' km') ? this.rangeValue.substring(0, this.rangeValue.length - 3).trim() : this.rangeValue)
      if (this.rangeValue.endsWith(' km')) { Span(' km').fontSize(this.small ? 10 : 12) }
    }.fontColor(this.ink).fontWeight(FontWeight.Bold).fontSize(this.metrics.range)
      .minFontSize(13).maxFontSize(this.metrics.range).maxLines(1).flexShrink(1)
      .accessibilityText(this.rangeLabel + ' ' + this.rangeValue)
  }

  @Builder battery() {
    Row({ space: 3 }) {
      this.icon($r('app.media.widget_icon_battery'), this.accent, this.small ? 13 : 16)
      Text(this.soc).fontSize(this.small ? 11 : 13).minFontSize(9).maxFontSize(this.small ? 11 : 13)
        .fontWeight(FontWeight.Medium).fontColor(this.ink).maxLines(1)
    }.accessibilityText('电量 ' + this.soc)
  }

  @Builder vehicleImage() {
    Image(this.vehicleArt === 'c10' ? $r('app.media.widget_vehicle_c10') : $r('app.media.widget_vehicle_b10'))
      .width(this.small ? '42%' : '46%').height('100%').objectFit(ImageFit.Contain).accessibilityLevel('no')
  }

  @Builder charge() {
    Row({ space: 3 }) {
      if (!this.small) {
        this.icon(this.chargeStatus === 'charging' ? $r('app.media.widget_icon_bolt') : $r('app.media.widget_icon_plug'), this.chargeInk, 13)
      }
      if (this.small || this.large || !this.power) {
        Text(this.charging).fontSize(this.small ? 10 : 11).minFontSize(8).maxFontSize(this.small ? 10 : 11)
          .fontColor(this.chargeInk).maxLines(1)
      }
      if (!this.small && this.power) {
        Text(this.power).fontSize(11).minFontSize(8).maxFontSize(11).fontColor(this.chargeInk).maxLines(1)
      }
    }.accessibilityGroup(true).accessibilityText(this.charging + ' ' + this.power)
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
      if (this.sentry) { this.sentryBadge() }
      if (!this.small || !this.sentry || this.state !== '已驻车' || this.directFeedback) {
        Row() {}.width(5).height(5).borderRadius(3).accessibilityLevel('no')
          .backgroundColor(!this.stale && (this.state === '已驻车' || this.state === '行驶中') ? this.accent : this.muted)
        Text(this.state).layoutWeight(this.directFeedback ? 3 : 0).fontColor(this.directFeedback ? this.ink : this.muted)
          .fontSize(this.small ? 9 : 11).minFontSize(8).maxFontSize(this.small ? 9 : 11).maxLines(this.directFeedback ? 2 : 1)
      }
      if (!this.small && !this.metrics.tight && !(this.compact && this.sentry) && this.reportTime && !this.directFeedback) {
        Text(this.reportTime).fontColor(this.muted).fontSize(10).maxLines(1).accessibilityText('车况上报时间 ' + this.reportTime)
      }
    }.width('100%')
  }

  @Builder overview() {
    Row({ space: this.small ? 3 : 6 }) {
      Column({ space: this.metrics.tight ? 0 : this.compact ? 1 : this.large ? 5 : 2 }) {
        Row({ space: 4 }) {
          this.range()
          if (!this.small && (!this.compact || !this.hasArt || this.rangeLabel !== '剩余续航')) {
            Text(this.rangeLabel).fontSize(10).minFontSize(8).maxFontSize(10).fontColor(this.muted).maxLines(1)
          }
        }.width('100%').layoutWeight(1).constraintSize({ maxHeight: this.metrics.range * 1.25 })
        if (this.large) {
          this.level('电量', this.soc, $r('app.media.widget_icon_battery'), this.accent)
          if (this.fuel) {
            this.level('油量', this.fuel, $r('app.media.widget_icon_fuel'),
              this.dark ? $r('app.color.widget_fuel_dark') : $r('app.color.widget_fuel_light'))
          }
          this.charge()
        } else if (this.small) {
          this.battery()
          this.charge()
        } else {
          Row({ space: this.compact ? 4 : 7 }) {
            this.battery()
            this.charge()
          }.width('100%')
        }
      }.height('100%').layoutWeight(1).alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Center)
      if (this.hasArt) { this.vehicleImage() }
    }.width('100%').layoutWeight(1)
  }

  @Builder level(label: string, value: string, image: Resource, tint: Resource) {
    Row({ space: 5 }) {
      this.icon(image, this.muted, 15)
      Text(label).fontSize(11).fontColor(this.muted)
      Progress({ value: Math.min(100, Math.max(0, parseFloat(value) || 0)), total: 100, type: ProgressType.Linear })
        .layoutWeight(1).style({ strokeWidth: 5 }).color(tint).backgroundColor(this.tile)
      Text(isNaN(parseFloat(value)) ? '—' : value).width(32).textAlign(TextAlign.End).fontSize(11).fontColor(this.ink)
    }.width('100%')
  }

  @Builder metric(label: string, value: string) {
    Column({ space: 2 }) {
      Text(label).fontSize(11).fontColor(this.muted).maxLines(1)
      Text(value).fontSize(13).minFontSize(9).maxFontSize(13).maxLines(1).fontWeight(FontWeight.Medium).fontColor(this.ink)
    }.layoutWeight(1)
  }

  @Builder details() {
    Column({ space: this.compact ? 4 : 7 }) {
      Row({ space: 5 }) {
        this.metric('车门', this.locked === '锁状态未知' ? '—' : this.locked)
        this.metric('车内温度', this.inside)
        if (this.odometer) { this.metric('总里程', this.odometer) }
      }.width('100%')
      if (this.tireAlert || this.tireBars.length > 0) {
        Row({ space: 4 }) {
          Column({ space: 2 }) {
            Text(this.tireAlert ? '胎压异常' : '胎压').fontSize(11).fontColor(this.tireAlert ? this.sentryInk : this.muted).maxLines(1)
            Text('bar').fontSize(11).fontColor(this.muted)
          }.width(50)
          this.metric('左前', this.tireBars[0] || '—')
          this.metric('右前', this.tireBars[1] || '—')
          this.metric('左后', this.tireBars[2] || '—')
          this.metric('右后', this.tireBars[3] || '—')
        }.width('100%')
      }
    }.width('100%').padding(this.compact ? 4 : 7).borderRadius(12).backgroundColor(this.tile)
      .margin({ bottom: this.compact ? 4 : 8 })
  }

  build() {
    Column() {
      this.header()
      this.overview()
      if (this.large) { this.details() }
      Row() {}.height(1).width('100%').backgroundColor(this.divider).accessibilityLevel('no')
      Row() {
        this.action(this.lockAction, 'lock', this.directLock, this.lockAction === '上锁' ? $r('app.media.widget_icon_lock') : $r('app.media.widget_icon_unlock'), this.canLock, this.lockAction === '上锁')
        this.action('空调', 'climate', this.directClimate, $r('app.media.widget_icon_fan'), this.canControl, this.climateOn)
        if (!this.small) {
          this.action('后备箱', 'trunk', this.directTrunk, this.trunkOpen ? $r('app.media.widget_icon_tailgate_open') : $r('app.media.widget_icon_tailgate'), this.canTrunk, this.trunkOpen)
          this.action('寻车', 'find', this.directFind, $r('app.media.widget_icon_find'), this.canFind, false)
        }
      }.width('100%').height(this.metrics.actionHeight)
    }.width('100%').height('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: this.metrics.side, right: this.metrics.side,
        top: this.metrics.tight ? 2 : this.compact ? 6 : this.large ? 14 : 9,
        bottom: this.metrics.tight ? 1 : this.small || this.compact ? 3 : 5 })
      .onSizeChange((_old: SizeOptions, size: SizeOptions) => this.resize(size))
      .backgroundColor(this.surface).borderRadius(23).onClick(() => this.open('open'))
  }
}
