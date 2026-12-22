import type { BackendConnection } from '../ha/backend.ts';
import type { Vehicle } from '../types.ts';
import { normalizedVin } from '../ha/discovery.ts';
import { shareExpired } from './protocol.ts';

// Missing references are not grants. Keep just enough to revalidate a previous
// pairing, never to display records or to contact a different car.
export type MissingMatch = { id: string; vin: string; location: boolean; deadline: number | null };
export type RecordConnection = BackendConnection & { recordKey: string; missingMatches?: MissingMatch[] };

export function updatedList(connection: RecordConnection, cars: Vehicle[]): RecordConnection {
  const previous: MissingMatch[] = [...(connection.missingMatches ?? []),
    ...connection.vehicles.filter(car => car.grants?.mileage && !shareExpired(car)).map(car => ({
      id: car.id, vin: normalizedVin(car.vin), location: car.grants?.location === true,
      deadline: car.shared && car.shareExpiresAt || null,
    }))];
  // Explicitly losing mileage, an expired share or a different binding is not
  // a temporary absence. Never substitute a new ID based on the VIN alone.
  const missingMatches = previous.filter(match => (!match.deadline || match.deadline > Date.now()) &&
    !cars.some(car => car.id === match.id || normalizedVin(car.vin) === match.vin));
  const vehicles = cars.filter(car => car.grants?.mileage && !shareExpired(car) &&
    !previous.some(row => (row.id === car.id) !== (row.vin === normalizedVin(car.vin))));
  return { ...connection, vehicles, missingMatches };
}
