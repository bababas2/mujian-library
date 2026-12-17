export function posterImageUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    const host = /^img([1-9])\.doubanio\.com$/i.exec(url.hostname);
    const image = /^\/view\/photo\/([sml]_ratio_poster)\/public\/(p\d{1,20}\.(?:jpe?g|png|webp))$/i.exec(url.pathname);
    if (host && image && ['http:', 'https:'].includes(url.protocol)) {
      return `/api/lookup/douban/poster/${host[1]}/${image[1].toLowerCase()}/${image[2].toLowerCase()}`;
    }
  } catch {
    // Other poster URLs keep their existing display path.
  }
  return value;
}
