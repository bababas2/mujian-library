function showTrack(element) {
  if (element) element.track.mode = 'showing';
}

export default function SubtitleTrack({ subtitle }) {
  if (!subtitle?.hasFile || !['srt', 'vtt'].includes(subtitle.format)) return null;
  return <track key={subtitle.id} ref={showTrack} kind="subtitles"
    onLoad={(event) => showTrack(event.currentTarget)}
    src={`/api/subtitles/${subtitle.id}/vtt`} srcLang={subtitle.language === 'other' ? undefined : subtitle.language}
    label={subtitle.groupName || subtitle.fileName || '字幕'} default />;
}
