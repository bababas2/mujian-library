export const KIND_LABELS = {
  movie: '电影', series: '剧集', variety: '综艺', other: '其他',
};

export const AIRING_LABELS = {
  ongoing: '连载中', completed: '已完结', unknown: '状态未知',
};

export const WATCH_LABELS = {
  want: '想看', watching: '在看', completed: '已看完', on_hold: '搁置', dropped: '弃看',
};

export const SOURCE_STATUS = {
  unknown: { label: '未检查', tone: 'neutral' },
  valid: { label: '可用', tone: 'success' },
  dead: { label: '已失效', tone: 'danger' },
  review: { label: '待确认', tone: 'warning' },
};

export const PLATFORM_LABELS = {
  weibo: '微博', bilibili: 'B站', netdisk: '网盘', direct: '直链', other: '其他',
};

export const LANGUAGE_LABELS = {
  'zh-CN': '简体中文', 'zh-TW': '繁体中文', en: '英语', ja: '日语', ko: '韩语', other: '其他',
};

export const VARIANT_LABELS = {
  simplified: '简体', traditional: '繁体', unknown: '简繁未标注',
};

export const FORMAT_LABELS = {
  srt: 'SRT', vtt: 'VTT', sup: 'SUP', ass: 'ASS', ssa: 'SSA', sub: 'SUB',
};

export const TITLE_STATUS_OPTIONS = Object.entries(WATCH_LABELS).map(([value, label]) => ({ value, label }));

// 可以通过第三方解析接口内嵌播放的来源平台（B站、微博、网盘有各自的真实流分支）。
export const EMBED_PLATFORMS = ['bilibili', 'weibo', 'other'];

export function buildParserSrc(template, url) {
  return String(template || '').replaceAll('{url}', encodeURIComponent(String(url || '')));
}
