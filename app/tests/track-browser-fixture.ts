// Load the same Vite graph (including HMR timestamps) as ExportTrack and
// trackPoster. A second React context or TrackMapError breaks identity checks.
export { createElement } from 'react';
export { createRoot } from 'react-dom/client';
export { flushSync } from 'react-dom';
export { QueryClient, QueryClientProvider } from '@tanstack/react-query';
export { ModelSnapshot } from '../src/features/context';
export { ExportTrack } from '../src/features/records/ExportTrack';
export { trackImage, TrackMapError } from '../src/features/records/trackExport';
export { posterBasemap } from '../src/features/records/trackBasemap';
