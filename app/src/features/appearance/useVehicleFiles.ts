import { useQuery, useQueryClient } from '@tanstack/react-query';
import { readDataset, saveDatasets, updateDataset } from '../../data/localDatabase';
import type { ModelFile, PreparedModel } from '../../data/cloud/modelBundle';

type FileSlot = 'photo' | 'model';
type Selection = { active: boolean; revision: number };
type Index = {
  photo?: Selection;
  model?: Selection & { paint?: { name: string; hex: string } };
};

// Scope the imported artwork independently of both the vendor cache and the
// receiver's original paint and wrap. Update its selection and bytes together.
export function useVehicleFiles(scope: string, mode: '2d' | '3d') {
  const qc = useQueryClient();
  const key = 'vehicle-files:' + scope;
  const indexKey = ['local', key];
  const index = useQuery({ queryKey: indexKey, enabled: !!scope, networkMode: 'always', retry: false, staleTime: Infinity,
    queryFn: async () => await readDataset<Index>(key) ?? {} });
  const selected = index.data ?? {};
  const usesPhoto = !!scope && mode === '2d' && !!selected.photo?.active;
  const usesModel = !!scope && mode === '3d' && !!selected.model?.active;
  const photo = useQuery({ queryKey: ['local', key, 'photo', selected.photo?.revision], enabled: usesPhoto,
    staleTime: Infinity, gcTime: 0, retry: false, networkMode: 'always', queryFn: async () => {
      const image = await readDataset<string>(key + ':photo');
      if (!image || !/^data:image\/(?:png|jpeg|webp);base64,/.test(image)) throw new Error('导入图片不可用');
      return image;
    } });
  async function originalFile() {
    const file = await readDataset<ModelFile>(key + ':model');
    if (!file || !(file.bytes instanceof ArrayBuffer)) throw new Error('导入文件不可用，请重新导入。');
    return file;
  }
  const model = useQuery({ queryKey: ['local', key, 'model', selected.model?.revision], enabled: usesModel,
    staleTime: Infinity, gcTime: 0, retry: false, networkMode: 'always', structuralSharing: false, queryFn: async () => {
      const { prepareModelFile } = await import('../../data/cloud/modelBundle');
      return prepareModelFile(await originalFile());
    } });
  async function save(slot: FileSlot, file: string | ModelFile, prepared: PreparedModel | undefined, signal: AbortSignal) {
    const revision = Date.now();
    const next = { ...selected, [slot]: { active: true, revision } };
    await saveDatasets([[key + ':' + slot, file], [key, next]], signal);
    qc.setQueryData(['local', key, slot, revision], slot === 'photo' ? file : prepared);
    qc.setQueryData(indexKey, next);
  }
  async function remove(slot: FileSlot) {
    const next = { ...selected };
    delete next[slot];
    await saveDatasets([[key + ':' + slot, null], [key, next]]);
    qc.setQueryData(indexKey, next);
    qc.removeQueries({ queryKey: ['local', key, slot] });
  }
  async function change(slot: FileSlot, update: { active?: boolean; paint?: { name: string; hex: string } }) {
    if (!selected[slot]) return;
    const next = await updateDataset<Index>(key, current => {
      if (!current || current[slot]?.revision !== selected[slot]?.revision) throw new Error('外观已更改，请重试。');
      return { ...current, [slot]: { ...current[slot], ...update } };
    });
    qc.setQueryData(indexKey, next);
  }
  return {
    key, model: usesModel ? model.data : undefined, photo: usesPhoto ? photo.data : undefined,
    usesPhoto, usesModel, selection: selected, pending: !!scope && index.isPending,
    failed: index.isError || (usesModel && model.isError) || (usesPhoto && photo.isError),
    save, remove, change, originalFile,
  };
}
