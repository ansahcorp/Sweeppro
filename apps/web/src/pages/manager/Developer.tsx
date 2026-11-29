// Manager portal developer surface — reuses the user DevPortal wholesale:
// /api/apikeys, /api/scopes, /api/webhooks and /api/developer/usage are all
// userId-scoped (auth-only), so a liquidity_manager JWT drives the same UI.
// Keys minted here authenticate with role 'liquidity_manager' and are
// hard-blocked from user-portal money movement server-side.
import DevPortal from '../user/DevPortal';

export default function Developer() {
  return <DevPortal />;
}
