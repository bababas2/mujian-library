export function mediaSourceConstructor(scope = globalThis) {
  return scope.MediaSource || scope.ManagedMediaSource || null;
}

export function mediaTypeSupported(type, scope = globalThis) {
  return Boolean(mediaSourceConstructor(scope)?.isTypeSupported(type));
}
