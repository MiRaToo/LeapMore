import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { VehicleChoices, VehicleNameForm } from '../account/VehicleChoices';
import { useModelContext } from '../context';
import { Icon } from '../../ui/Icon';
import { Sheet } from '../../ui/components';

export function HomeFleet({ active }: { active: boolean }) {
  const model = useModelContext();
  const navigate = useNavigate();
  const [panel, setPanel] = useState<'fleet' | 'rename'>();
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (panel === 'rename') field.current?.focus(); }, [panel]);
  function close() { setPanel(undefined); }
  useEffect(() => { if (!active) close(); }, [active]);
  function choose(id: string) {
    const car = model.vehicles.find(entry => entry.id === id);
    if (!car || model.expired) return;
    close();
    model.setVehicleId(car.id);
    if (model.shouldGuideBatterySetup(car)) navigate('/vehicles?setting=capacity');
    else model.setToast('已切换至' + (model.localVehicleName(car) || car.nickname));
  }
  return <>
    <div className="name">
      <button type="button" className="name-btn" aria-haspopup="dialog" aria-expanded={!!panel}
        aria-description="切换车辆或修改昵称" onClick={() => setPanel('fleet')}>{model.name}</button>
    </div>
    {active && panel === 'fleet' && <Sheet title="我的车辆" close={close} showClose className="fleet-sheet">
      <div className="settings-detail">
        <VehicleChoices selected={model.vehicleId} choose={choose} disableSelected />
      </div>
      <div className="fleet-option"><span>当前车型</span><small>{model.vehicle?.model} {model.vehicle?.year}</small></div>
      <button className="fleet-option" type="button" onClick={() => setPanel('rename')}>
        <span>修改昵称</span><small>{model.name}</small><Icon name="chevron" size={14} />
      </button>
    </Sheet>}
    {active && panel === 'rename' && <Sheet title="修改昵称" className="fleet-rename" close={close}
      back={() => setPanel('fleet')} showClose>
      <VehicleNameForm close={close} field={field} />
    </Sheet>}
  </>;
}
