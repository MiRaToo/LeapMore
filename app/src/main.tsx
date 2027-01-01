import './platform/abortCompatibility';
import 'core-js/es/object/has-own';
import 'core-js/es/array/at';
import { createRoot } from 'react-dom/client';
import { AppRouter } from './ui/AppRouter';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { ModelProvider } from './features/context';
import { androidWidgetControl } from './platform/widgets';
import { markWidgetTiming } from './platform/widgetTiming';
import './theme.css';
import './app.css';
import './ui/surfaces.css';
import './ui/picker.css';
import './features/appearance/market.css';
import './features/vehicle/home.css';
import './features/vehicle/parking.css';
import './features/vehicle/charge.css';
import './features/records/records.css';
import './features/records/detail.css';
import './features/records/stats.css';
import './features/settings/settings.css';
import './features/account/account.css';
import './features/vehicle/widgets.css';
import { installIosMotion } from './ui/iosMotion';
import './ui/iosMotion.css';

installIosMotion();
const queries = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnReconnect: 'always', retry: 1 } } });
const widgetControl = androidWidgetControl();
if (widgetControl) {
  markWidgetTiming('launch', Number(new URLSearchParams(location.search).get('receivedAt')) || undefined);
  document.documentElement.classList.add('widget-control-window');
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queries}><AppRouter><ModelProvider widgetControl={!!widgetControl}><App widgetControl={widgetControl} /></ModelProvider></AppRouter></QueryClientProvider>,
);
