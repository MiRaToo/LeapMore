const binding = new LocalStorage();

@Entry(binding)
@Component
struct WidgetCard {
  @LocalStorageProp('dimension') dimension: number = 2;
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

  private get small(): boolean { return this.dimension === 2; }
  private get large(): boolean { return this.dimension === 4; }
  private get hasArt(): boolean { return this.vehicleArt === 'c10' || this.vehicleArt === 'b10'; }
  private get actionSize(): number { return this.small ? 28 : this.large ? 36 : 32; }
  private get dark(): boolean { return this.colorScheme === 'dark'; }
  private get surface(): Resource { return this.dark ? $r('app.color.widget_surface_dark') : $r('app.color.widget_surface_light'); }
  private get tile(): Resource { return this.dark ? $r('app.color.widget_tile_dark') : $r('app.color.widget_tile_light'); }
  private get ink(): Resource { return this.dark ? $r('app.color.widget_ink_dark') : $r('app.color.widget_ink_light'); }
  private get muted(): Resource { return this.dark ? $r('app.color.widget_muted_dark') : $r('app.color.widget_muted_light'); }
  private get accent(): Resource { return this.dark ? $r('app.color.widget_accent_dark') : $r('app.color.widget_accent_light'); }
  private get selected(): Resource { return this.dark ? $r('app.color.widget_selected_dark') : $r('app.color.widget_selected_light'); }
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
    Column({ space: 2 }) {
      Row() {
        this.icon(image, active ? this.accent : this.ink, this.small ? 16 : 18)
      }.width(this.actionSize).height(this.actionSize).borderRadius(this.actionSize / 2)
        .backgroundColor(active ? this.selected : this.tile).justifyContent(FlexAlign.Center)
      Text(label).fontSize(this.small ? 10 : 11).fontColor(active ? this.accent : this.ink).maxLines(1)
    }.layoutWeight(1).height(this.actionSize + 16).justifyContent(FlexAlign.Center).opacity(enabled ? 1 : 0.52)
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
    }.fontColor(this.ink).fontWeight(FontWeight.Bold).fontSize(this.small ? 23 : this.large ? 34 : 28)
      .minFontSize(15).maxFontSize(this.small ? 23 : this.large ? 34 : 28).maxLines(1)
      .accessibilityText(this.rangeLabel + ' ' + this.rangeValue)
  }

  @Builder battery() {
    Row({ space: 3 }) {
      this.icon($r('app.media.widget_icon_battery'), this.accent, 15)
      Text(this.soc).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.ink).maxLines(1)
    }.accessibilityText('电量 ' + this.soc)
  }

  @Builder vehicleImage() {
    Image(this.vehicleArt === 'c10' ? $r('app.media.widget_vehicle_c10') : $r('app.media.widget_vehicle_b10'))
      .width('100%').height('100%').objectFit(ImageFit.Contain).accessibilityText(this.vehicleName)
  }

  @Builder charge() {
    Row({ space: 4 }) {
      Row({ space: 3 }) {
        if (!this.small) {
          this.icon(this.chargeStatus === 'charging' ? $r('app.media.widget_icon_bolt') : $r('app.media.widget_icon_plug'), this.chargeInk, 12)
        }
        Text(this.charging).fontSize(10).fontColor(this.chargeInk).maxLines(1)
      }.backgroundColor(this.chargeActive ? this.selected : this.tile).borderRadius(6)
        .padding({ left: 4, right: 4, top: this.small ? 1 : 3, bottom: this.small ? 1 : 3 })
      if (!this.small && this.power) { Text(this.power).fontSize(10).minFontSize(8).maxFontSize(10).fontColor(this.ink).maxLines(1) }
    }
  }

  @Builder sentryBadge() {
    Row({ space: 4 }) {
      Row() {}.width(5).height(5).borderRadius(3).backgroundColor(this.sentryInk).accessibilityLevel('no')
      Text('哨兵模式').fontSize(this.small ? 10 : 11).fontColor(this.sentryInk).fontWeight(FontWeight.Medium).maxLines(1)
    }
  }

  @Builder status() {
    Row({ space: 5 }) {
      if (this.sentry) { this.sentryBadge() }
      Text(this.state).layoutWeight(1).fontColor(this.directFeedback ? this.ink : this.muted)
        .fontSize(11).minFontSize(9).maxFontSize(11).maxLines(this.directFeedback ? 2 : 1)
      if (!this.large && this.reportTime && !this.directFeedback) {
        Text(this.reportTime).fontColor(this.muted).fontSize(10).maxLines(1)
      }
    }.width('100%')
  }

  @Builder smallSummary() {
    Row({ space: 4 }) {
      Column() { this.range() }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      this.battery()
    }.width('100%')
    Row({ space: 3 }) {
      if (this.sentry) { this.sentryBadge() }
      else { Text(this.rangeLabel).fontSize(10).fontColor(this.muted).maxLines(1) }
      Blank().layoutWeight(1)
      this.charge()
    }.width('100%')
    Column({ space: 2 }) {
      if (this.hasArt) {
        Column() { this.vehicleImage() }.width('100%').layoutWeight(1)
      } else if (this.vehicleName && !this.directFeedback) {
        Text(this.vehicleName).maxLines(1).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.ink)
      }
      if (this.stale || this.directFeedback || !this.hasArt || this.state !== '已驻车') {
        Text(this.state).fontColor(this.directFeedback ? this.ink : this.muted).fontSize(11)
          .minFontSize(9).maxFontSize(11).maxLines(this.directFeedback ? 2 : 1)
      }
    }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
  }

  @Builder wideSummary() {
    if (this.large && (this.vehicleName || this.reportTime)) {
      Row({ space: 6 }) {
        Text(this.vehicleName).layoutWeight(1).maxLines(1).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.ink)
        if (this.reportTime) { Text(this.reportTime + ' 上报').fontSize(11).fontColor(this.muted).maxLines(1) }
      }.width('100%')
    }
    Row({ space: 6 }) {
      Column({ space: 3 }) {
        Row({ space: 6 }) {
          this.range()
          Text(this.rangeLabel).fontSize(11).fontColor(this.muted).maxLines(1)
        }
        Row({ space: 6 }) {
          if (!this.large) { this.battery() }
          this.charge()
        }
        if (!this.directFeedback) { this.status() }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      if (this.hasArt) {
        Column() { this.vehicleImage() }.width('44%').height('100%')
      } else if (!this.large && this.vehicleName) {
        Text(this.vehicleName).width('36%').fontSize(14).maxLines(2).textAlign(TextAlign.End).fontColor(this.ink)
      }
    }.width('100%').layoutWeight(1)
    if (this.directFeedback) { this.status() }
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
    Column({ space: 8 }) {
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
    }.width('100%').padding(8).borderRadius(12).backgroundColor(this.tile)
  }

  build() {
    Column({ space: this.large ? 6 : 3 }) {
      if (this.small) { this.smallSummary() }
      else { this.wideSummary() }
      if (this.large) {
        this.level('电量', this.soc, $r('app.media.widget_icon_battery'), this.accent)
        if (this.fuel) { this.level('油量', this.fuel, $r('app.media.widget_icon_fuel'), this.dark ? $r('app.color.widget_fuel_dark') : $r('app.color.widget_fuel_light')) }
        this.details()
      }
      Row({ space: 5 }) {
        this.action(this.lockAction, 'lock', this.directLock, this.lockAction === '上锁' ? $r('app.media.widget_icon_lock') : $r('app.media.widget_icon_unlock'), this.canLock, this.lockAction === '上锁')
        this.action('空调', 'climate', this.directClimate, $r('app.media.widget_icon_fan'), this.canControl, this.climateOn)
        if (!this.small) {
          this.action('后备箱', 'trunk', this.directTrunk, this.trunkOpen ? $r('app.media.widget_icon_tailgate_open') : $r('app.media.widget_icon_tailgate'), this.canTrunk, this.trunkOpen)
          this.action('寻车', 'find', this.directFind, $r('app.media.widget_icon_find'), this.canFind, false)
        }
      }.width('100%')
    }.padding(this.small ? 11 : 12).width('100%').height('100%').alignItems(HorizontalAlign.Start)
      .backgroundColor(this.surface).borderRadius(23).onClick(() => this.open('open'))
  }
}
