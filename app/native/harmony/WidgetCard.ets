import { WidgetBody } from './WidgetBody';
import { WidgetValues } from './WidgetValues';

const binding = new LocalStorage();

@Entry(binding)
@Component
struct WidgetCard {
  @LocalStorageProp('dimension') dimension: number = 2;
  @LocalStorageProp('fontScale') fontScale: number = 1;
  @LocalStorageProp('upperScale') upperScale: number = 1;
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

  private content(): WidgetValues {
    return {
      dimension: this.dimension,
      fontScale: this.fontScale,
      upperScale: this.upperScale,
      vehicleName: this.vehicleName,
      vehicleArt: this.vehicleArt,
      simulated: this.simulated,
      canLocate: this.canLocate,
      reportTime: this.reportTime,
      tireBars: this.tireBars,
      tireAlert: this.tireAlert,
      range: this.rangeValue,
      electricRange: this.electricRange,
      fuelRange: this.fuelRange,
      rangeLabel: this.rangeLabel,
      soc: this.soc,
      fuel: this.fuel,
      charging: this.charging,
      chargeStatus: this.chargeStatus,
      state: this.state,
      stale: this.stale,
      sentry: this.sentry,
      power: this.power,
      locked: this.locked,
      inside: this.inside,
      odometer: this.odometer,
      colorScheme: this.colorScheme,
      lockAction: this.lockAction,
      climateOn: this.climateOn,
      trunkOpen: this.trunkOpen,
      canLock: this.canLock,
      canControl: this.canControl,
      canTrunk: this.canTrunk,
      canFind: this.canFind,
      directTarget: this.directTarget,
      directFeedback: this.directFeedback,
      directLock: this.directLock,
      directClimate: this.directClimate,
      directTrunk: this.directTrunk,
      directFind: this.directFind,
    };
  }

  private dispatch(key: string, direct: string): void {
    if (direct && this.directTarget) {
      postCardAction(this, { action: 'message', params: { slot: key, command: direct, target: this.directTarget } });
    } else {
      postCardAction(this, { action: 'router', abilityName: 'EntryAbility', params: { leapWidgetAction: key } });
    }
  }

  build() {
    Stack() {
      WidgetBody({ data: this.content(), dispatch: (key: string, direct: string) => this.dispatch(key, direct) })
    }.width('100%').height('100%')
  }
}
