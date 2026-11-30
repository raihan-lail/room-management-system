import { Router } from "express";
import { getFloorMap, updateFloorMap } from "../controllers/floor-map.controller";
import { requirePermission } from "../middleware/permission.middleware";
import { authenticate } from "../middleware/auth.middleware";

const floorMapRouter = Router();
floorMapRouter.use(authenticate);

floorMapRouter.get("/:floorId/map", requirePermission("rooms.map"), getFloorMap);
floorMapRouter.put("/:floorId/map", requirePermission("rooms.map.edit"), updateFloorMap);

export default floorMapRouter;