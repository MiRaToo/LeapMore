import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { readDataset, updateDataset } from '../../data/localDatabase';
import { copyId } from '../../data/historyCopy';
import type { VinHistory } from '../../data/vinHistory';
import type { Charge } from '../../data/ha/measurements';

type ChargeKey = Pick<Charge, 'id' | 'sampledId' | 'startedAt' | 'endedAt'>;
type SavedFee = { ids: string[]; amount: number; automatic?: boolean };

export function useChargeFees(scope: string, aliases?: Map<string, string[]>, ownedLegacyScope = '', previous?: VinHistory) {
  const actual = useChargeAmounts('charge-fees', scope, aliases, ownedLegacyScope, previous?.fees);
  const rate = useChargeAmounts('charge-rates', scope, aliases, '', previous?.rates);
  return { ...actual, rate };
}

function useChargeAmounts(kind: 'charge-fees' | 'charge-rates', scope: string, aliases?: Map<string, string[]>, ownedLegacyScope = '', inherited?: Map<string, number>) {
  const client = useQueryClient();
  const storageKey = kind + ':' + scope;
  const query = useQuery({ queryKey: [storageKey], enabled: !!scope, staleTime: Infinity, networkMode: 'always',
    queryFn: async () => {
      const current = await readDataset<SavedFee[]>(storageKey);
      if (current !== undefined || !ownedLegacyScope) return current ?? [];
      const legacy = await readDataset<SavedFee[]>('charge-fees:' + ownedLegacyScope);
      return legacy ? updateDataset<SavedFee[]>(storageKey, prior => prior ?? legacy) : [];
    } });
  const byId = useMemo(() => {
    const amounts = new Map<string, number | undefined>();
    for (const fee of query.data ?? []) for (const id of fee.ids) amounts.set(id, fee.automatic ? undefined : fee.amount);
    return amounts;
  }, [query.data]);
  const idsFor = useCallback((charge: ChargeKey) => {
    const ids = [copyId('charge', charge), charge.id, ...(charge.sampledId ? [charge.sampledId] : []),
      ...(aliases?.get(charge.id) ?? [])];
    return scope.startsWith('vin-v1:') && charge.endedAt != null ? ids.filter(id => id.startsWith('copy-charge-')) : ids;
  }, [aliases, scope]);
  const get = useCallback((charge: ChargeKey) => {
    const ids = idsFor(charge);
    for (const id of ids) if (byId.has(id)) return byId.get(id);
    if (inherited) for (const id of ids) if (inherited.has(id)) return inherited.get(id);
  }, [byId, idsFor, inherited]);
  async function save(charge: ChargeKey, amount: number | null) {
    if (!scope || (amount !== null && (!Number.isFinite(amount) || amount < 0))) throw new Error('无法保存本次电费。');
    await client.cancelQueries({ queryKey: [storageKey], exact: true });
    const saved = await updateDataset<SavedFee[]>(storageKey, prior => {
      const ids = new Set(idsFor(charge));
      const other = (prior ?? []).filter(fee => {
        if (!fee.ids.some(id => ids.has(id))) return true;
        for (const id of fee.ids) ids.add(id);
        return false;
      });
      if (amount !== null) other.push({ ids: [...ids], amount });
      else if (scope.startsWith('vin-v1:') || Array.from(ids).some(id => inherited?.has(id))) other.push({ ids: [...ids], amount: 0, automatic: true });
      return other;
    });
    client.setQueryData([storageKey], saved);
  }
  return { scope, get, save, ready: !!scope && query.isSuccess, readError: query.isError, retry: query.refetch };
}
