export const MERGE_FAILURE_NOTICE =
  'Nie udało się przenieść produktów z koszyka gościa. Sprawdź zawartość koszyka.'

let pendingNotice = null

export function setMergeFailureNotice() {
  pendingNotice = MERGE_FAILURE_NOTICE
}

/** Returns the pending notice once, then clears it. */
export function takeMergeFailureNotice() {
  const notice = pendingNotice
  pendingNotice = null
  return notice
}

export function clearMergeFailureNoticeForTests() {
  pendingNotice = null
}

/**
 * Maps mergeGuestCartAfterLogin result to a one-shot storefront notice.
 * Unexpected shapes set the notice (safer than silent success).
 */
export function applyMergeResultNotice(result) {
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    if (result.code === 'processed') {
      return
    }

    if (result.code === 'skipped' && result.reason !== 'missing_csrf') {
      return
    }
  }

  setMergeFailureNotice()
}
