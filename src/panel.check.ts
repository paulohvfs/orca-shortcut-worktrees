// `orca plugin check` renders the panel once per scenario with the worker on a fresh host. The
// worker would call Shortcut and the orca CLI, so only the token form renders for real here.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  noToken: {}
})
