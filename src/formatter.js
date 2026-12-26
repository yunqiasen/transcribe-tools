function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function formatTimestamp(seconds, separator) {
  const totalMs = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}${separator}${pad(millis, 3)}`;
}

export function formatSegmentsAsSrt(segments) {
  return (segments || [])
    .map((segment, index) => {
      const startTs = formatTimestamp(segment.start, ',');
      const endTs = formatTimestamp(segment.end, ',');
      return `${index + 1}\n${startTs} --> ${endTs}\n${segment.text}`;
    })
    .join('\n\n');
}

export function formatSegmentsAsVtt(segments) {
  const body = (segments || [])
    .map((segment) => {
      const startTs = formatTimestamp(segment.start, '.');
      const endTs = formatTimestamp(segment.end, '.');
      return `${startTs} --> ${endTs}\n${segment.text}`;
    })
    .join('\n\n');
  return body ? `WEBVTT\n\n${body}` : 'WEBVTT\n';
}

export function formatVerboseJson({ segments, text, language = 'auto', duration }) {
  const safeSegments = (segments || []).map((segment, index) => ({
    id: index,
    start: Number(segment.start || 0),
    end: Number(segment.end || 0),
    text: String(segment.text ?? ''),
  }));
  const computedDuration =
    duration !== undefined && duration !== null
      ? Number(duration)
      : safeSegments.length > 0
        ? safeSegments[safeSegments.length - 1].end
        : 0;
  const resolvedText =
    text !== undefined && text !== null
      ? String(text)
      : safeSegments.map((segment) => segment.text).join('\n');

  return {
    task: 'transcribe',
    language: language || 'auto',
    duration: computedDuration,
    text: resolvedText,
    segments: safeSegments,
  };
}
