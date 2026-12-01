import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MERGE_FAILURE_NOTICE,
  applyMergeResultNotice,
  clearMergeFailureNoticeForTests,
  setMergeFailureNotice,
  takeMergeFailureNotice,
} from '../app/modules/cart/merge-notice-handoff.js'

describe('merge notice handoff', () => {
  it('set → take returns the notice once, then clears', () => {
    clearMergeFailureNoticeForTests()
    setMergeFailureNotice()

    assert.equal(takeMergeFailureNotice(), MERGE_FAILURE_NOTICE)
    assert.equal(takeMergeFailureNotice(), null)
  })

  it('applyMergeResultNotice sets notice for failed and missing_csrf', () => {
    clearMergeFailureNoticeForTests()
    applyMergeResultNotice({ code: 'failed', status: 503 })
    assert.equal(takeMergeFailureNotice(), MERGE_FAILURE_NOTICE)

    applyMergeResultNotice({ code: 'skipped', reason: 'missing_csrf' })
    assert.equal(takeMergeFailureNotice(), MERGE_FAILURE_NOTICE)
  })

  it('applyMergeResultNotice ignores processed and plain skipped', () => {
    clearMergeFailureNoticeForTests()
    applyMergeResultNotice({ code: 'processed' })
    assert.equal(takeMergeFailureNotice(), null)

    applyMergeResultNotice({ code: 'skipped' })
    assert.equal(takeMergeFailureNotice(), null)
  })

  it('applyMergeResultNotice treats unexpected results as notice', () => {
    clearMergeFailureNoticeForTests()
    applyMergeResultNotice(null)
    assert.equal(takeMergeFailureNotice(), MERGE_FAILURE_NOTICE)

    applyMergeResultNotice({ code: 'unknown' })
    assert.equal(takeMergeFailureNotice(), MERGE_FAILURE_NOTICE)
  })

  it('notice payload has no http status or tokens', () => {
    clearMergeFailureNoticeForTests()
    applyMergeResultNotice({
      code: 'failed',
      status: 403,
      accessToken: 'secret-token',
    })
    const notice = takeMergeFailureNotice()
    assert.equal(notice, MERGE_FAILURE_NOTICE)
    assert.equal(notice.includes('403'), false)
    assert.equal(notice.includes('secret-token'), false)
    assert.equal(notice.includes('failed'), false)
  })
})
