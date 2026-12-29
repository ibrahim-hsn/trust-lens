import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/manual-upgrade.js";
export default toVercelHandler(onRequest);
