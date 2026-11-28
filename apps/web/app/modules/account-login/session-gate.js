export function accountSessionGateDecision(status) {
  if (status === 401) {
    return 'login'
  }

  return 'allow'
}

export async function runAdminSessionGate(requestFetch) {
  try {
    await requestFetch('/api/v1/auth/session')
    return 'allow'
  } catch (error) {
    return accountSessionGateDecision(readFetchStatus(error))
  }
}

function readFetchStatus(error) {
  if (!error || typeof error !== 'object') {
    return 0
  }

  if (Number.isInteger(error.statusCode)) {
    return error.statusCode
  }

  if (Number.isInteger(error.status)) {
    return error.status
  }

  if (Number.isInteger(error.response?.status)) {
    return error.response.status
  }

  return 0
}
