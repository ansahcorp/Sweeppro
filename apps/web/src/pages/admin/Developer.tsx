// Admin portal developer surface — reuses the user DevPortal wholesale:
// /api/apikeys, /api/scopes, /api/webhooks and /api/developer/usage are all
// userId-scoped (auth-only), so an admin JWT drives the same UI.
// Keys minted here authenticate with role 'admin'.
import DevPortal from '../user/DevPortal';

export default function Developer() {
  return <DevPortal />;
}
