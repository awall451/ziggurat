import { invalidateAll } from '$app/navigation';
import { navigating } from '$app/state';

/**
 * Reload the page's data in the background, unless the tab is hidden or a
 * navigation is loading. A reload is itself a navigation to the current page:
 * started while the owner's click is still loading, it would win and the
 * click would do nothing.
 */
export function refreshNow() {
  if (document.visibilityState !== 'visible' || navigating.to) return;
  invalidateAll().catch(() => {});
}
