// A ModelScope platform credential must never follow an invitation to an
// arbitrary server. Construct the exact official origin from a single DNS label.
const slug = /^[a-z0-9](?:[a-z0-9-]{0,54}[a-z0-9])?$/;
const api = /^https:\/\/studio-([a-z0-9-]{1,56})\.api-inference\.modelscope\.net$/;
export function studioAddress(input: string): string | undefined {
  if (typeof input !== 'string' || input.length > 512 || /[\x00-\x1f\x7f\\?#@%]/.test(input)) return;
  const raw = input.trim().toLowerCase().replace(/\/$/, '');
  const page = /^https:\/\/(?:www\.)?modelscope\.cn\/studios\/([a-z0-9-]+)\/([a-z0-9-]+)(?:\/settings)?$/.exec(raw);
  const name = page ? page[1] + '-' + page[2] :
    api.exec(raw)?.[1] ?? /^https:\/\/([a-z0-9-]{1,56})\.ms\.show$/.exec(raw)?.[1];
  if (!name || !slug.test(name)) return;
  return 'https://studio-' + name + '.api-inference.modelscope.net';
}
export const studioOrigin = (url: string) => !!url && studioAddress(url) === url;
export const validStudioToken = (token: unknown): token is string =>
  typeof token === 'string' && /^ms-[A-Za-z0-9._~-]{10,512}$/.test(token);
export const studioTokenPage = 'https://modelscope.cn/my/settings/token';
export function studioManageUrl(url: string) {
  const label = api.exec(url)?.[1];
  return label && slug.test(label) ? 'https://' + label + '.ms.show/' : undefined;
}
export const studioAuthHint = '魔搭令牌未通过验证，请检查有效期或更新令牌。原设备配对已保留。';
