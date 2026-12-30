import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import Konva from "konva";
import { jsPDF } from "jspdf";
import MainLayout from "../../components/MainLayout";
import BookingTooltip from "../../components/BookingTooltip";
import apiRequest from "../../api/client";

import { getFloorMap, updateFloorMap } from "../../api/floorMap";
import { getTooltipPosition } from "../../utils/tooltip";
import FlexibleButton from "../../components/FlexibleButtons";

const OBJECT_TYPES = [
  "ROOM",
  "BED",
  "WALL",
  "DOOR",
  "STAIR",
  "ELEVATOR",
  "LABEL",
];
const DRAW_SHAPES = ["RECTANGLE", "SQUARE", "CIRCLE", "ELLIPSE", "TRIANGLE", "POLYGON"];
const TYPE_SIZES = {
  ROOM: [220, 150],
  BED: [90, 48],
  WALL: [180, 12],
  DOOR: [60, 12],
  STAIR: [90, 70],
  ELEVATOR: [70, 70],
  LABEL: [140, 36],
};
function createMapShapeNode(shape, width, height, styles = {}, sides = 6) {
  if (shape === "CIRCLE")
    return new Konva.Circle({
      x: width / 2,
      y: height / 2,
      radius: Math.min(width, height) / 2,
      ...styles,
    });
  if (shape === "ELLIPSE")
    return new Konva.Ellipse({
      x: width / 2,
      y: height / 2,
      radiusX: width / 2,
      radiusY: height / 2,
      ...styles,
    });
  if (shape === "TRIANGLE" || shape === "POLYGON") {
    const radius = Math.min(width, height) / 2;
    const node = new Konva.RegularPolygon({
      x: width / 2,
      y: height / 2,
      radius,
      sides: shape === "TRIANGLE" ? 3 : Math.max(3, Math.min(12, sides)),
      ...styles,
    });
    node.scale({ x: width / (radius * 2), y: height / (radius * 2) });
    return node;
  }
  return new Konva.Rect({ x: 0, y: 0, width, height, ...styles });
}
const themeColor = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const getLocalDate = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

function getBedStatusColor(status) {
  const value = String(status ?? "VACANT").toUpperCase();
  if (["OCCUPIED", "IN_HOUSE"].includes(value))
    return themeColor("--status-in_house-bg");
  if (["BOOKED", "CONFIRMED", "HOME_LEAVE"].includes(value))
    return themeColor("--status-confirmed-bg");
  if (value === "ALLOCATED") return themeColor("--status-allocated-bg");
  if (["VACANT", "AVAILABLE"].includes(value))
    return themeColor("--status-in_house-fg");
  return themeColor("--status-checked_out-bg");
}

function displayName(entity) {
  return entity?.name ?? entity?.code ?? entity?.bedNumber ?? entity?.id ?? "";
}

function roomOptionLabel(room) {
  const purpose = room?.allocation?.purpose;
  return purpose
    ? `${displayName(room)} · Allocated: ${purpose}`
    : displayName(room);
}

function toMapBooking(bed) {
  const booking = bed?.bookings?.[0];
  if (!booking) return null;
  const resident = booking.resident;
  const homeLeaves = Array.isArray(booking?.homeLeaves) ? booking.homeLeaves : [];
  const activeHomeLeave =
    homeLeaves.find((leave) =>
      ["ACTIVE", "UPCOMING"].includes(String(leave?.status).toUpperCase())
    ) ?? homeLeaves[0] ?? null;
  return {
    ...booking,
    room: bed?.room?.name ?? "",
    bed,
    guest: {
      name: resident?.fullName ?? "Unknown resident",
      company: resident?.company ?? "",
      gender: resident?.gender ?? "",
      country: resident?.nationality ?? "",
      dept: resident?.department ?? "",
      meal_type: resident?.mealType ?? "",
      email: resident?.email ?? "",
      phone: resident?.phone ?? "",
    },
    booked_at: booking?.createdAt
      ? String(booking.createdAt).slice(0, 10)
      : "",
    started_at: String(booking?.startedAt ?? "").slice(0, 10),
    ended_at: String(booking?.endedAt ?? "").slice(0, 10),
    home_leave_started_at: activeHomeLeave?.startedAt
      ? String(activeHomeLeave.startedAt).slice(0, 10)
      : "",
  };
}

function rotatePoint(x, y, rotation) {
  const radians = ((rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

function isWithinRoom(object, room) {
  const centerX = object.x + object.width / 2;
  const centerY = object.y + object.height / 2;
  const local = rotatePoint(
    centerX - room.x,
    centerY - room.y,
    -(room.rotation ?? 0),
  );
  return (
    local.x >= 0 &&
    local.y >= 0 &&
    local.x <= room.width &&
    local.y <= room.height
  );
}

function findParentRoom(object, objects, beds) {
  if (object?.type !== "BED") return null;
  const bed = beds.find((item) => item.id === object.bedId) ?? object.bed;
  const roomId = bed?.roomId ?? bed?.room?.id;
  if (!roomId) return null;
  const roomObjects = objects.filter(
    (item) => item.type === "ROOM" && item.roomId === roomId,
  );
  if (object.parentRoomId)
    return (
      roomObjects.find((room) => room.roomId === object.parentRoomId) ?? null
    );
  return roomObjects.find((room) => isWithinRoom(object, room)) ?? null;
}

function assignRoomParents(objects, beds) {
  const bedById = new Map(beds.map((bed) => [bed.id, bed]));
  const mapRooms = objects.filter((object) => object.type === "ROOM");
  return objects.map((object) => {
    if (object.type !== "BED" || object.parentRoomId) return object;
    const bed = bedById.get(object.bedId) ?? object.bed;
    const roomId = bed?.roomId ?? bed?.room?.id;
    const parentRoom = mapRooms.find(
      (room) => room.roomId === roomId && isWithinRoom(object, room),
    );
    return parentRoom
      ? { ...object, parentRoomId: parentRoom.roomId }
      : object;
  });
}

function applyRoomTransform(objects, room, from, to) {
  const scaleX = from.width ? to.width / from.width : 1;
  const scaleY = from.height ? to.height / from.height : 1;
  const rotationDelta = (to.rotation ?? 0) - (from.rotation ?? 0);
  return objects.map((object) => {
    if (object.id === room.id) return { ...object, ...to };
    if (object.type !== "BED" || object.parentRoomId !== room.roomId)
      return object;
    const local = rotatePoint(
      object.x - from.x,
      object.y - from.y,
      -(from.rotation ?? 0),
    );
    const world = rotatePoint(
      local.x * scaleX,
      local.y * scaleY,
      to.rotation ?? 0,
    );
    return {
      ...object,
      x: to.x + world.x,
      y: to.y + world.y,
      width: Math.max(1, object.width * scaleX),
      height: Math.max(1, object.height * scaleY),
      rotation: (object.rotation ?? 0) + rotationDelta,
    };
  });
}

const MAP_OBJECT_OMIT_KEYS = new Set([
  "room",
  "bed",
  "parentRoomId",
  "createdAt",
  "updatedAt",
]);
const SHAPE_LABEL_PREFIX = "__floor_map_shape__:";

function toStoredObject(object) {
  const stored = Object.fromEntries(
    Object.entries(object).filter(([key]) => !MAP_OBJECT_OMIT_KEYS.has(key)),
  );
  if (object.shape) {
    stored.label = `${SHAPE_LABEL_PREFIX}${JSON.stringify({
      shape: object.shape,
      label: object.label ?? "",
      fontSize: object.fontSize ?? 12,
      sides: object.sides ?? 6,
    })}`;
  }
  return stored;
}

function fromStoredObject(object) {
  if (!object.label?.startsWith(SHAPE_LABEL_PREFIX)) return object;
  try {
    return { ...object, ...JSON.parse(object.label.slice(SHAPE_LABEL_PREFIX.length)) };
  } catch {
    return object;
  }
}

function responseError(error) {
  if (error.status === 401)
    return "Your session has expired. Please sign in again.";
  if (error.status === 403)
    return "You do not have permission to view or edit this floor map.";
  if (error.status === 404) return "The selected floor was not found.";
  if (error.status === 409)
    return "This floor map was modified by another user. Please reload the map before saving your changes.";
  if (error.status === 400 || error.status === 422)
    return "The floor map contains invalid layout data. Review the object positions and sizes.";
  return error.status >= 500
    ? "The server could not process the floor map. Please try again."
    : "Unable to load the floor map.";
}

export default function BookingMapView() {
  const navigate = useNavigate();
  const [locations, setLocations] = useState([]);
  const [floorId, setFloorId] = useState("");
  const [map, setMap] = useState(null);
  const [draft, setDraft] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [beds, setBeds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [addType, setAddType] = useState("");
  const [drawingShape, setDrawingShape] = useState("");
  const [canvasReady, setCanvasReady] = useState(false);
  const [canvasRevision, setCanvasRevision] = useState(0);
  const [exportSize, setExportSize] = useState({ width: 1600, height: 1000 });
  const [editorCollapsed, setEditorCollapsed] = useState(false);
  const [backgroundImage, setBackgroundImage] = useState(null);
  const [viewport, setViewport] = useState({ width: 900, height: 600 });
  const [hoveredBooking, setHoveredBooking] = useState(null);
  const [tooltipPosition, setTooltipPosition] = useState(null);
  const stageHost = useRef(null);
  const drawingShapeRef = useRef("");
  const shapeStartRef = useRef(null);
  const shapePreviewRef = useRef(null);
  const exportFormatRef = useRef(null);
  const stageRef = useRef(null);
  const layerRef = useRef(null);
  const transformerRef = useRef(null);
  const tooltipRef = useRef(null);
  const hoverAnchorRef = useRef(null);
  const objects = useMemo(
    () => (editing ? (draft?.objects ?? []) : (map?.objects ?? [])),
    [editing, draft, map],
  );
  const hasUnsavedChanges =
    editing && JSON.stringify(draft) !== JSON.stringify(map);
  const floors = useMemo(
    () =>
      locations.flatMap((location) =>
        (location.floors ?? []).map((floor) => ({
          ...floor,
          locationName: location.name,
        })),
      ),
    [locations],
  );
  const selected = objects.find((object) => object.id === selectedId);
  const placedRoomIds = new Set(
    objects
      .filter((object) => object.type === "ROOM")
      .map((object) => object.roomId),
  );
  const availableRooms = rooms.filter((room) => !placedRoomIds.has(room.id));
  const floor = floors.find((item) => item.id === floorId);
  const canvasWidth = (editing ? draft?.width : map?.width) ?? 0;
  const canvasHeight = (editing ? draft?.height : map?.height) ?? 0;

  const loadFloorMap = useCallback(
    async (id) => {
      if (!id) return;
      setLoading(true);
      setError("");
      setNotice("");
      setSelectedId(null);
      setMap(null);
      try {
        const [mapResponse, roomResponse, bedResponse] = await Promise.all([
          getFloorMap(id),
          apiRequest(
            `/api/rooms?floorId=${encodeURIComponent(id)}&pageSize=100`,
          ),
          apiRequest(
            `/api/bed?floorId=${encodeURIComponent(id)}&pageSize=100&date=${getLocalDate()}`,
          ),
        ]);
        const nextMap = mapResponse?.data;
        if (!nextMap) throw new Error("Floor map response was empty");
        const getItems = (response) =>
          response?.data ?? response?.rooms ?? response?.beds ?? [];
        const loadRemaining = async (path, response) => {
          const totalPages = Number(response?.pagination?.totalPages ?? 1);
          if (totalPages <= 1) return getItems(response);
          const pages = await Promise.all(
            Array.from({ length: totalPages - 1 }, (_, index) =>
              apiRequest(`${path}&page=${index + 2}`),
            ),
          );
          return [...getItems(response), ...pages.flatMap(getItems)];
        };
        const [allRooms, allBeds] = await Promise.all([
          loadRemaining(
            `/api/rooms?floorId=${encodeURIComponent(id)}&pageSize=100`,
            roomResponse,
          ),
          loadRemaining(
            `/api/bed?floorId=${encodeURIComponent(id)}&pageSize=100&date=${getLocalDate()}`,
            bedResponse,
          ),
        ]);
        const mapObjects = assignRoomParents(
          (nextMap.objects ?? []).map(fromStoredObject),
          allBeds,
        );
        setMap({ ...nextMap, objects: mapObjects });
        setDraft(null);
        setRooms(allRooms);
        setBeds(allBeds);
        setBackgroundImage(null);
        if (nextMap.backgroundImage) {
          const image = new window.Image();
          image.onload = () => setBackgroundImage(image);
          image.src = nextMap.backgroundImage;
        }
      } catch (err) {
        if (err.status === 401) navigate("/login", { replace: true });
        setError(responseError(err));
        setMap(null);
      } finally {
        setLoading(false);
      }
    },
    [navigate],
  );

  useEffect(() => {
    let active = true;
    apiRequest("/api/location")
      .then((response) => {
        if (!active) return;
        const next = response?.data ?? [];
        setLocations(next);
        const first = next.flatMap((item) => item.floors ?? [])[0];
        if (first) {
          setFloorId(first.id);
          loadFloorMap(first.id);
        } else {
          setLoading(false);
          setError("No floors are available.");
        }
      })
      .catch((err) => {
        if (active) {
          if (err.status === 401) navigate("/login", { replace: true });
          setLoading(false);
          setError(responseError(err));
        }
      });
    return () => {
      active = false;
    };
  }, [navigate, loadFloorMap]);
  useEffect(() => {
    if (!stageHost.current) return undefined;
    const resize = () =>
      setViewport({
        width: Math.max(320, stageHost.current.clientWidth),
        height: Math.max(400, stageHost.current.clientHeight),
      });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stageHost.current);
    return () => observer.disconnect();
  }, [loading, floorId]);
  useEffect(() => {
    const handler = (event) => {
      if (hasUnsavedChanges) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [hasUnsavedChanges]);

  const setObjects = (updater) =>
    setDraft((current) => ({
      ...current,
      objects:
        typeof updater === "function" ? updater(current.objects) : updater,
    }));
  const beginEdit = () => {
    setDraft(structuredClone(map));
    setEditing(true);
    setNotice("");
  };
  const discard = () => {
    setDraft(null);
    setEditing(false);
    setSelectedId(null);
    setNotice("");
  };
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const response = await updateFloorMap(floorId, {
        version: draft.version,
        width: draft.width,
        height: draft.height,
        backgroundImage: draft.backgroundImage ?? null,
        objects: draft.objects.map(toStoredObject),
      });
      const saved = response?.data;
      setMap(
        saved
          ? {
              ...saved,
              objects: assignRoomParents(
                (saved.objects ?? []).map(fromStoredObject),
                beds,
              ),
            }
          : saved,
      );
      setDraft(null);
      setEditing(false);
      setSelectedId(null);
      setNotice("Floor map saved.");
    } catch (err) {
      if (err.status === 401) navigate("/login", { replace: true });
      setError(responseError(err));
    } finally {
      setSaving(false);
    }
  };
  const addObject = (type, entity) => {
    if ((type === "ROOM" || type === "BED") && !entity) return;
    const duplicate = objects.some((object) =>
      type === "ROOM"
        ? object.roomId === entity.id
        : type === "BED"
          ? object.bedId === entity.id
          : false,
    );
    if (duplicate) {
      setError(`That ${type.toLowerCase()} is already placed on this map.`);
      return;
    }
    const nextZIndex =
      Math.max(0, ...objects.map((item) => item.zIndex ?? 0)) + 1;
    const newId = () => `local-${crypto.randomUUID()}`;
    if (type === "ROOM") {
      const allRoomBeds = beds.filter(
        (bed) => (bed.roomId ?? bed.room?.id) === entity.id,
      );
      const roomBeds = entity.allocation ? [] : allRoomBeds;
      const columns = Math.max(
        1,
        Math.min(3, Math.ceil(Math.sqrt(roomBeds.length || 1))),
      );
      const roomWidth = Math.max(TYPE_SIZES.ROOM[0], columns * 102 + 24);
      const rows = Math.ceil(roomBeds.length / columns);
      const roomHeight = Math.max(TYPE_SIZES.ROOM[1], 36 + rows * 56 + 12);
      const x = 40;
      const y = 40;
      const roomObject = {
        id: newId(),
        type,
        roomId: entity.id,
        room: entity,
        x,
        y,
        width: roomWidth,
        height: roomHeight,
        rotation: 0,
        zIndex: nextZIndex,
      };
      const bedObjects = roomBeds.map((bed, index) => {
        const existing = objects.find(
          (object) => object.type === "BED" && object.bedId === bed.id,
        );
        return {
          ...existing,
          id: existing?.id ?? newId(),
          type: "BED",
          bedId: bed.id,
          bed,
          parentRoomId: entity.id,
          x: x + 12 + (index % columns) * 102,
          y: y + 36 + Math.floor(index / columns) * 56,
          width: existing?.width ?? 90,
          height: existing?.height ?? 48,
          rotation: existing?.rotation ?? 0,
          zIndex: nextZIndex + 1,
        };
      });
      const roomBedIds = new Set(allRoomBeds.map((bed) => bed.id));
      setObjects((items) => [
        ...items.filter(
          (object) => !(object.type === "BED" && roomBedIds.has(object.bedId)),
        ),
        roomObject,
        ...bedObjects,
      ]);
      setSelectedId(roomObject.id);
      return;
    }
    const [width, height] = TYPE_SIZES[type];
    const object = {
      id: newId(),
      type,
      x: 40,
      y: 40,
      width,
      height,
      rotation: 0,
      zIndex: nextZIndex,
      ...(type === "BED" ? { bedId: entity.id, bed: entity } : {}),
      ...(type === "LABEL" ? { label: "Label" } : {}),
    };
    setObjects((items) => [...items, object]);
    setSelectedId(object.id);
  };

  const updateHoverPosition = useCallback(() => {
    const node = tooltipRef.current;
    const anchor = hoverAnchorRef.current;
    if (!node || !anchor) return;
    setTooltipPosition(getTooltipPosition(anchor, node.getBoundingClientRect()));
  }, []);

  useLayoutEffect(() => {
    if (!hoveredBooking) return undefined;
    updateHoverPosition();
    window.addEventListener("scroll", updateHoverPosition, true);
    window.addEventListener("resize", updateHoverPosition);
    return () => {
      window.removeEventListener("scroll", updateHoverPosition, true);
      window.removeEventListener("resize", updateHoverPosition);
    };
  }, [hoveredBooking, updateHoverPosition]);

  useEffect(() => {
    if (!map || !layerRef.current || !canvasReady) return;
    const layer = layerRef.current;
    transformerRef.current?.remove();
    layer.destroyChildren();
    if (transformerRef.current) layer.add(transformerRef.current);
    layer.add(
      new Konva.Rect({
        x: 0,
        y: 0,
        width: canvasWidth,
        height: canvasHeight,
        fill: themeColor("--status-in_house-fg"),
        stroke: themeColor("--status-checked_out-border"),
        strokeWidth: 1,
        listening: false,
      }),
    );
    if (backgroundImage)
      layer.add(
        new Konva.Image({
          x: 0,
          y: 0,
          width: canvasWidth,
          height: canvasHeight,
          image: backgroundImage,
          listening: false,
        }),
      );
    const sorted = [...objects].sort(
      (a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0),
    );
    const bedsByRoom = new Map();
    const standalone = [];
    for (const object of sorted) {
      const parentRoom = findParentRoom(object, objects, beds);
      if (parentRoom) {
        const parentEntity =
          rooms.find((item) => item.id === parentRoom.roomId) ??
          parentRoom.room;
        if (parentEntity?.allocation) continue;
        const list = bedsByRoom.get(parentRoom.id) ?? [];
        list.push(object);
        bedsByRoom.set(parentRoom.id, list);
      } else {
        standalone.push(object);
      }
    }
    const buildGroup = (object, parentRoom = null) => {
      const room =
        rooms.find((item) => item.id === object.roomId) ?? object.room;
      const bed = beds.find((item) => item.id === object.bedId) ?? object.bed;
      const bedStatus =
        bed?.status ??
        bed?.currentStatus ??
        (bed?.bookings?.some((item) => item.status === "IN_HOUSE")
          ? "IN_HOUSE"
          : "VACANT");
      const isSelected = object.id === selectedId;
      const shapeKind = object.type === "LABEL" ? object.shape : null;
      const allocation =
        object.type === "ROOM" ? (room?.allocation ?? null) : null;
      const isHomeLeave =
        object.type === "BED" &&
        String(bedStatus ?? "").toUpperCase() === "HOME_LEAVE";
      const isVipRoom =
        object.type === "ROOM" &&
        String(room?.type ?? "Standard").toUpperCase() === "VIP";
      const bedRoom =
        bed?.room ??
        rooms.find(
          (item) =>
            item.id === (bed?.roomId ?? object.roomId ?? parentRoom?.roomId),
        ) ??
        parentRoom?.room ??
        null;
      const isNonBookableBed =
        object.type === "BED" && bedRoom?.isBookable === false;
      const offset = parentRoom
        ? rotatePoint(
            object.x - parentRoom.x,
            object.y - parentRoom.y,
            -(parentRoom.rotation ?? 0),
          )
        : { x: object.x, y: object.y };
      const group = new Konva.Group({
        x: offset.x,
        y: offset.y,
        rotation: parentRoom
          ? (object.rotation ?? 0) - (parentRoom.rotation ?? 0)
          : (object.rotation ?? 0),
        draggable: editing && !drawingShape && !parentRoom,
        name: `map-object-${object.id}`,
      });
      const shapeStyles = {
        fill: shapeKind
          ? themeColor("--status-confirmed-bg")
          : object.type === "BED"
          ? isNonBookableBed
            ? themeColor("--status-checked_out-bg")
            : getBedStatusColor(bedStatus)
          : allocation
            ? themeColor("--status-allocated-bg")
            : object.type === "ROOM"
              ? isVipRoom
                ? themeColor("--status-confirmed-bg")
                : themeColor("--status-in_house-fg")
              : object.type === "WALL"
                ? themeColor("--status-unknown-fg")
                : object.type === "DOOR"
                  ? themeColor("--status-confirmed-bg")
                  : themeColor("--status-archived-bg"),
        stroke: isSelected
          ? themeColor("--brand-nav")
          : shapeKind
            ? themeColor("--brand-bold")
            : isNonBookableBed
              ? themeColor("--status-checked_out-border")
              : isHomeLeave
                ? themeColor("--status-home_leave-border")
                : allocation
                  ? themeColor("--status-allocated-border")
                  : object.type === "ROOM"
                    ? isVipRoom
                      ? themeColor("--brand-bold")
                      : themeColor("--brand-nav")
                    : themeColor("--status-checked_out-border"),
        strokeWidth: isSelected ? 3 : isVipRoom ? 2 : 1.5,
        cornerRadius: object.type === "ROOM" ? 3 : 2,
        dash: allocation ? [8, 4] : undefined,
        listening: true,
      };
      const shapeNode = shapeKind
        ? createMapShapeNode(
            shapeKind,
            object.width,
            object.height,
            shapeStyles,
            object.sides,
          )
        : new Konva.Rect({
        x: 0,
        y: 0,
        width: object.width,
        height: object.height,
        fill:
          object.type === "BED"
            ? isNonBookableBed
              ? themeColor("--status-checked_out-bg")
              : getBedStatusColor(bedStatus)
            : allocation
              ? themeColor("--status-allocated-bg")
              : object.type === "ROOM"
                ? isVipRoom
                  ? themeColor("--status-confirmed-bg")
                  : themeColor("--status-in_house-fg")
                : object.type === "WALL"
                  ? themeColor("--status-unknown-fg")
                  : object.type === "DOOR"
                    ? themeColor("--status-confirmed-bg")
                    : themeColor("--status-archived-bg"),
        stroke: isSelected
          ? themeColor("--brand-nav")
          : isNonBookableBed
            ? themeColor("--status-checked_out-border")
            : isHomeLeave
              ? themeColor("--status-home_leave-border")
              : allocation
                ? themeColor("--status-allocated-border")
                : object.type === "ROOM"
                  ? isVipRoom
                    ? themeColor("--brand-bold")
                    : themeColor("--brand-nav")
                  : themeColor("--status-checked_out-border"),
        strokeWidth: isSelected ? 3 : isVipRoom ? 2 : 1.5,
        cornerRadius: object.type === "ROOM" ? 3 : 2,
        dash: allocation ? [8, 4] : undefined,
      });
      group.add(shapeNode);
      if (object.type === "WALL") {
        /* the filled rectangle represents the wall */
      } else if (object.type === "DOOR") {
        group.add(
          new Konva.Arc({
            x: 0,
            y: object.height,
            innerRadius: object.width,
            outerRadius: object.width + 1,
            angle: 90,
            rotation: 270,
            stroke: themeColor("--brand-nav"),
            strokeWidth: 1,
          }),
        );
      } else if (object.type === "STAIR") {
        for (let i = 1; i < 5; i += 1)
          group.add(
            new Konva.Line({
              points: [
                0,
                (object.height * i) / 5,
                object.width,
                (object.height * i) / 5,
              ],
              stroke: themeColor("--status-unknown-fg"),
              strokeWidth: 1,
            }),
          );
      } else if (object.type === "ELEVATOR") {
        group.add(
          new Konva.Line({
            points: [object.width / 2, 0, object.width / 2, object.height],
            stroke: themeColor("--status-unknown-fg"),
            strokeWidth: 1,
          }),
        );
      } else if (object.type === "LABEL") {
        /* label text below */
      }
      const residentName = bed?.bookings?.[0]?.resident?.fullName;
      const label =
        object.type === "ROOM"
          ? allocation?.purpose || displayName(room)
          : object.type === "BED"
            ? displayName(bed)
            : object.type === "LABEL"
              ? object.label ?? ""
              : object.type;
      const bedLabel =
        object.type === "BED"
          ? isNonBookableBed
            ? `${label || "Bed"}\nNON-BOOKABLE`
            : `${label || "Bed"}${residentName ? `\n${residentName}` : ""}${bedStatus ? `\n${String(bedStatus).replaceAll("_", " ")}` : ""}`
          : object.type === "LABEL"
            ? label
            : label || object.type;
      if (bedLabel) group.add(
        new Konva.Text({
          x: 5,
          y: object.type === "ROOM" ? 5 : 0,
          width: object.width - 10,
          height:
            object.type === "ROOM"
              ? allocation
                ? Math.max(24, object.height - 10)
                : 24
              : object.height,
          text: bedLabel,
          fontFamily: "Segoe UI, Arial",
          fontSize: object.fontSize ?? (object.type === "ROOM" ? 15 : isNonBookableBed ? 10 : 12),
          fontStyle: object.type === "ROOM" ? "bold" : "normal",
          fill:
            shapeKind
              ? themeColor("--brand-nav")
              : allocation
              ? themeColor("--status-allocated-fg")
              : isNonBookableBed
                ? themeColor("--status-checked_out-fg")
                : isHomeLeave
                  ? themeColor("--status-confirmed-fg")
                  : isVipRoom
                    ? themeColor("--status-confirmed-fg")
                    : ["IN_HOUSE", "OCCUPIED"].includes(bedStatus) &&
                        object.type === "BED"
                      ? themeColor("--status-in_house-fg")
                      : themeColor("--status-unknown-fg"),
          align: "center",
          verticalAlign: object.type === "ROOM" ? "top" : "middle",
          wrap: "word",
          listening: false,
        }),
      );
      group.on("click tap", (event) => {
        event.cancelBubble = true;
        setSelectedId(object.id);
      });
      if (object.type === "BED" && !editing) {
        group.on("mouseenter", () => {
          const booking = toMapBooking(bed);
          const host = stageHost.current;
          if (!booking || !host) return;
          const box = group.getClientRect();
          const hostBox = host.getBoundingClientRect();
          hoverAnchorRef.current = {
            top: hostBox.top + box.y,
            bottom: hostBox.top + box.y + box.height,
            left: hostBox.left + box.x,
            width: box.width,
          };
          setHoveredBooking(booking);
        });
        group.on("mouseleave", () => {
          hoverAnchorRef.current = null;
          setHoveredBooking(null);
          setTooltipPosition(null);
        });
        group.on("mousedown touchstart", () => {
          hoverAnchorRef.current = null;
          setHoveredBooking(null);
          setTooltipPosition(null);
        });
      }
      if (!parentRoom) {
        group.on("dragend", () => {
          if (!editing) return;
          setObjects((items) => {
            const item = items.find((entry) => entry.id === object.id);
            if (!item) return items;
            if (item.type === "ROOM")
              return applyRoomTransform(items, item, item, {
                ...item,
                x: group.x(),
                y: group.y(),
              });
            return items.map((entry) =>
              entry.id === item.id
                ? { ...entry, x: group.x(), y: group.y() }
                : entry,
            );
          });
        });
        group.on("transformend", () => {
          if (!editing) return;
          const scaleX = group.scaleX();
          const scaleY = group.scaleY();
          setObjects((items) => {
            const item = items.find((entry) => entry.id === object.id);
            if (!item) return items;
            const isRoundOrSquare = ["CIRCLE", "SQUARE"].includes(item.shape);
            const shapeSize = Math.max(item.width * scaleX, item.height * scaleY);
            const next = {
              ...item,
              x: group.x(),
              y: group.y(),
              width: Math.max(16, isRoundOrSquare ? shapeSize : item.width * scaleX),
              height: Math.max(12, isRoundOrSquare ? shapeSize : item.height * scaleY),
              rotation: group.rotation(),
            };
            if (item.type === "ROOM")
              return applyRoomTransform(items, item, item, next);
            return items.map((entry) => (entry.id === item.id ? next : entry));
          });
        });
      }
      return group;
    };
    for (const object of standalone) {
      const group = buildGroup(object);
      layer.add(group);
      if (object.type === "ROOM") {
        for (const bedObject of bedsByRoom.get(object.id) ?? [])
          group.add(buildGroup(bedObject, object));
      }
    }
    if (editing && selectedId) {
      const selectedNode = layer.findOne(`.map-object-${selectedId}`);
      const selectedObject = objects.find((object) => object.id === selectedId);
      const parentRoom = selectedObject
        ? findParentRoom(selectedObject, objects, beds)
        : null;
      if (selectedNode && !parentRoom)
        transformerRef.current?.nodes([selectedNode]);
      else transformerRef.current?.nodes([]);
    } else transformerRef.current?.nodes([]);
    transformerRef.current?.moveToTop();
    layer.batchDraw();
  }, [
    map,
    objects,
    rooms,
    beds,
    editing,
    selectedId,
    canvasReady,
    canvasWidth,
    canvasHeight,
    backgroundImage,
    canvasRevision,
    updateHoverPosition,
    drawingShape,
  ]);

  useLayoutEffect(() => {
    if (!map || !stageHost.current) return undefined;
    const stage = new Konva.Stage({
      container: stageHost.current,
      width: stageHost.current.clientWidth,
      height: stageHost.current.clientHeight,
      draggable: true,
    });
    const layer = new Konva.Layer();
    const transformer = new Konva.Transformer({
      rotateEnabled: true,
      resizeEnabled: true,
      enabledAnchors: [
        "top-left",
        "top-right",
        "bottom-left",
        "bottom-right",
        "middle-left",
        "middle-right",
        "top-center",
        "bottom-center",
      ],
      borderStroke: themeColor("--brand-nav"),
      anchorStroke: themeColor("--brand-nav"),
      anchorFill: themeColor("--status-in_house-fg"),
      anchorSize: 8,
    });
    layer.add(transformer);
    stage.add(layer);
    const stageWidth = stageHost.current.clientWidth;
    const stageHeight = stageHost.current.clientHeight;
    const initialZoom = Math.min(
      (stageWidth - 40) / map.width,
      (stageHeight - 40) / map.height,
      1,
    );
    stage.scale({ x: initialZoom, y: initialZoom });
    stage.position({
      x: (stageWidth - map.width * initialZoom) / 2,
      y: (stageHeight - map.height * initialZoom) / 2,
    });
    setZoom(initialZoom);
    stage.on("dragstart", () => {
      hoverAnchorRef.current = null;
      setHoveredBooking(null);
      setTooltipPosition(null);
    });
    stage.on("wheel", (event) => {
      event.evt.preventDefault();
      hoverAnchorRef.current = null;
      setHoveredBooking(null);
      setTooltipPosition(null);
      const old = stage.scaleX();
      const pointer = stage.getPointerPosition();
      const point = {
        x: (pointer.x - stage.x()) / old,
        y: (pointer.y - stage.y()) / old,
      };
      const next = Math.max(
        0.2,
        Math.min(3, old * (event.evt.deltaY > 0 ? 0.9 : 1.1)),
      );
      stage.scale({ x: next, y: next });
      stage.position({
        x: pointer.x - point.x * next,
        y: pointer.y - point.y * next,
      });
      setZoom(next);
    });
    stage.on("click tap", (event) => {
      if (event.target === stage) setSelectedId(null);
    });
    stageRef.current = stage;
    layerRef.current = layer;
    transformerRef.current = transformer;
    setCanvasReady(true);
    setCanvasRevision((revision) => revision + 1);
    return () => {
      stage.destroy();
      stageRef.current = null;
      layerRef.current = null;
      transformerRef.current = null;
      setCanvasReady(false);
    };
  }, [map]);
  useEffect(() => {
    drawingShapeRef.current = drawingShape;
    const stage = stageRef.current;
    const layer = layerRef.current;
    if (!stage || !layer || !canvasReady) return undefined;
    stage.draggable(!(editing && drawingShape));
    if (!editing || !drawingShape) return undefined;

    const getMapPoint = () => {
      const pointer = stage.getPointerPosition();
      return pointer
        ? stage.getAbsoluteTransform().copy().invert().point(pointer)
        : null;
    };
    const normalizedShape = (start, point) => {
      let endX = Math.max(0, Math.min(canvasWidth, point.x));
      let endY = Math.max(0, Math.min(canvasHeight, point.y));
      if (drawingShape === "SQUARE" || drawingShape === "CIRCLE") {
        const size = Math.max(Math.abs(endX - start.x), Math.abs(endY - start.y));
        endX = start.x + Math.sign(endX - start.x || 1) * size;
        endY = start.y + Math.sign(endY - start.y || 1) * size;
      }
      return {
        x: Math.min(start.x, endX),
        y: Math.min(start.y, endY),
        width: Math.abs(endX - start.x),
        height: Math.abs(endY - start.y),
      };
    };
    const updatePreview = (bounds) => {
      const preview = shapePreviewRef.current;
      if (!preview) return;
      preview.position({ x: bounds.x, y: bounds.y });
      preview.destroyChildren();
      preview.add(
        createMapShapeNode(drawingShape, bounds.width, bounds.height, {
          fill: themeColor("--status-confirmed-bg"),
          stroke: themeColor("--brand-bold"),
          strokeWidth: 2,
        }),
      );
      preview.add(
        new Konva.Text({
          x: 5,
          y: 0,
          width: Math.max(0, bounds.width - 10),
          height: bounds.height,
          text: "Label",
          fontFamily: "Segoe UI, Arial",
          fontSize: 12,
          fill: themeColor("--brand-nav"),
          align: "center",
          verticalAlign: "middle",
          listening: false,
        }),
      );
      layer.batchDraw();
    };
    const handleStart = (event) => {
      event.evt?.preventDefault();
      event.cancelBubble = true;
      const point = getMapPoint();
      if (!point) return;
      shapeStartRef.current = point;
      const preview = new Konva.Group({ listening: false });
      shapePreviewRef.current = preview;
      layer.add(preview);
      updatePreview(normalizedShape(point, point));
    };
    const handleMove = () => {
      if (!shapeStartRef.current) return;
      const point = getMapPoint();
      if (point) updatePreview(normalizedShape(shapeStartRef.current, point));
    };
    const handleEnd = () => {
      if (!shapeStartRef.current) return;
      const point = getMapPoint();
      const bounds = point
        ? normalizedShape(shapeStartRef.current, point)
        : null;
      shapeStartRef.current = null;
      shapePreviewRef.current?.destroy();
      shapePreviewRef.current = null;
      if (!bounds || bounds.width < 12 || bounds.height < 12) {
        layer.batchDraw();
        return;
      }
      const id = `local-${crypto.randomUUID()}`;
      const shapeObject = {
        id,
        type: "LABEL",
        shape: drawingShape,
        label: "Label",
        fontSize: 12,
        sides: drawingShape === "POLYGON" ? 6 : undefined,
        ...bounds,
        rotation: 0,
        zIndex: Math.max(0, ...objects.map((item) => item.zIndex ?? 0)) + 1,
      };
      setObjects((items) => [...items, shapeObject]);
      setSelectedId(id);
      drawingShapeRef.current = "";
      setDrawingShape("");
      layer.batchDraw();
    };
    stage.on("mousedown touchstart", handleStart);
    stage.on("mousemove touchmove", handleMove);
    stage.on("mouseup touchend", handleEnd);
    return () => {
      stage.off("mousedown touchstart", handleStart);
      stage.off("mousemove touchmove", handleMove);
      stage.off("mouseup touchend", handleEnd);
      shapePreviewRef.current?.destroy();
      shapePreviewRef.current = null;
      shapeStartRef.current = null;
    };
  }, [drawingShape, editing, canvasReady, canvasWidth, canvasHeight, objects]);
  useEffect(() => {
    if (!stageRef.current || !canvasReady) return;
    stageRef.current.width(viewport.width);
    stageRef.current.height(viewport.height);
    stageRef.current.batchDraw();
  }, [viewport.width, viewport.height, canvasReady]);
  useEffect(() => {
    if (stageRef.current) stageRef.current.scale({ x: zoom, y: zoom });
  }, [zoom]);

  const fitMap = (width = canvasWidth, height = canvasHeight) => {
    if (!map || !stageRef.current || !width || !height) return;
    const scale = Math.min(
      (viewport.width - 40) / width,
      (viewport.height - 40) / height,
      1,
    );
    setZoom(scale);
    stageRef.current.position({
      x: (viewport.width - width * scale) / 2,
      y: (viewport.height - height * scale) / 2,
    });
  };

  const exportMap = (format) => {
    try {
      const stage = stageRef.current;
      if (!stage || !map || !canvasWidth || !canvasHeight) return;
      const isJpeg = format === "JPEG";
      const width = Math.max(640, Math.min(5000, Number(exportSize.width) || 1600));
      const height = Math.max(480, Math.min(5000, Number(exportSize.height) || 1000));
      const previousTransform = {
        scaleX: stage.scaleX(),
        scaleY: stage.scaleY(),
        x: stage.x(),
        y: stage.y(),
      };
      let mapCanvas;
      try {
        stage.scale({ x: 1, y: 1 });
        stage.position({ x: 0, y: 0 });
        stage.batchDraw();
        const pixelRatio = Math.min(
          2,
          Math.max(1, width / canvasWidth, height / canvasHeight),
        );
        mapCanvas = stage.toCanvas({
          x: 0,
          y: 0,
          width: canvasWidth,
          height: canvasHeight,
          pixelRatio,
        });
      } finally {
        stage.scale({ x: previousTransform.scaleX, y: previousTransform.scaleY });
        stage.position({ x: previousTransform.x, y: previousTransform.y });
        stage.batchDraw();
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas export is unavailable");
      context.fillStyle = themeColor("--status-in_house-fg");
      context.fillRect(0, 0, width, height);

      const scaleBase = Math.min(width, height);
      const padding = Math.round(Math.min(32, Math.max(14, scaleBase * 0.02)));
      const titleSize = Math.round(Math.min(30, Math.max(15, scaleBase * 0.024)));
      const titleText = [floor?.locationName, floor?.name ?? "Floor map"]
        .filter(Boolean)
        .join(" · ");
      const headerHeight = padding + Math.round(titleSize * 1.3);
      context.fillStyle = themeColor("--brand-nav");
      context.textAlign = "left";
      context.textBaseline = "top";
      context.font = `600 ${titleSize}px sans-serif`;
      context.fillText(titleText, padding, padding);

      const legendItems = [
        ["Occupied", "--status-in_house-bg", "--status-checked_out-border"],
        ["Booked", "--status-confirmed-bg", "--status-checked_out-border"],
        ["Home leave", "--status-confirmed-bg", "--status-home_leave-border"],
        ["Non-bookable bed", "--status-checked_out-bg", "--status-checked_out-border"],
        ["Vacant", "--status-in_house-fg", "--status-checked_out-border"],
        ["Allocated room", "--status-allocated-bg", "--status-allocated-border"],
        ["Standard room", "--status-in_house-fg", "--brand-nav"],
        ["VIP room", "--status-confirmed-bg", "--brand-bold"],
        ["Other", "--status-checked_out-bg", "--status-checked_out-border"],
      ];
      const legendFontSize = Math.round(
        Math.min(16, Math.max(10, scaleBase * 0.012)),
      );
      const swatchSize = Math.round(legendFontSize * 0.85);
      const itemGap = Math.round(legendFontSize * 0.9);
      const rowHeight = Math.round(legendFontSize * 1.6);
      context.font = `${legendFontSize}px sans-serif`;
      const legendRows = [];
      let legendRow = [];
      let legendRowWidth = 0;
      const maxRowWidth = width - padding * 2;
      for (const item of legendItems) {
        const itemWidth = swatchSize + 6 + context.measureText(item[0]).width;
        if (
          legendRow.length &&
          legendRowWidth + itemGap + itemWidth > maxRowWidth
        ) {
          legendRows.push(legendRow);
          legendRow = [];
          legendRowWidth = 0;
        }
        legendRowWidth += (legendRow.length ? itemGap : 0) + itemWidth;
        legendRow.push(item);
      }
      if (legendRow.length) legendRows.push(legendRow);
      const footerHeight = legendRows.length * rowHeight + padding;

      const mapArea = {
        x: padding,
        y: headerHeight,
        width: width - padding * 2,
        height: height - headerHeight - footerHeight,
      };
      const mapScale = Math.min(
        mapArea.width / mapCanvas.width,
        mapArea.height / mapCanvas.height,
      );
      const mapWidth = mapCanvas.width * mapScale;
      const mapHeight = mapCanvas.height * mapScale;
      context.drawImage(
        mapCanvas,
        mapArea.x + (mapArea.width - mapWidth) / 2,
        mapArea.y + (mapArea.height - mapHeight) / 2,
        mapWidth,
        mapHeight,
      );

      context.font = `${legendFontSize}px sans-serif`;
      context.textBaseline = "middle";
      let legendY = height - footerHeight + padding / 2 + rowHeight / 2;
      for (const row of legendRows) {
        let legendX = padding;
        for (const [label, fillColor, borderColor] of row) {
          context.fillStyle = themeColor(fillColor);
          context.strokeStyle = themeColor(borderColor);
          context.lineWidth = 1;
          context.fillRect(
            legendX,
            legendY - swatchSize / 2,
            swatchSize,
            swatchSize,
          );
          context.strokeRect(
            legendX,
            legendY - swatchSize / 2,
            swatchSize,
            swatchSize,
          );
          context.fillStyle = themeColor("--brand-nav");
          context.fillText(label, legendX + swatchSize + 6, legendY);
          legendX +=
            swatchSize + 6 + context.measureText(label).width + itemGap;
        }
        legendY += rowHeight;
      }
      const dataUrl = canvas.toDataURL(isJpeg ? "image/jpeg" : "image/png", 1);
      const baseName = (floor?.name ?? "floor-map").replace(/[\\/:*?"<>|]/g, "-");

      if (format === "PDF") {
        const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
        const pageWidth = pdf.internal.pageSize.getWidth();
        const pageHeight = pdf.internal.pageSize.getHeight();
        const imageRatio = canvas.width / canvas.height;
        const pageRatio = pageWidth / pageHeight;
        const width = imageRatio > pageRatio ? pageWidth : pageHeight * imageRatio;
        const height = imageRatio > pageRatio ? pageWidth / imageRatio : pageHeight;
        pdf.addImage(dataUrl, "PNG", (pageWidth - width) / 2, (pageHeight - height) / 2, width, height);
        pdf.save(`${baseName}.pdf`);
      } else {
        const link = document.createElement("a");
        link.href = dataUrl;
        link.download = `${baseName}.${isJpeg ? "jpg" : "png"}`;
        link.click();
      }
      if (exportFormatRef.current) exportFormatRef.current.open = false;
    } catch {
      setError("Unable to export the floor map. Please try again.");
    }
  };
  const zoomBy = (factor) =>
    setZoom((value) => Math.max(0.2, Math.min(3, value * factor)));
  const selectedEntity =
    selected?.type === "ROOM"
      ? (rooms.find((item) => item.id === selected.roomId) ?? selected.room)
      : selected?.type === "BED"
        ? (selected.bed ?? beds.find((item) => item.id === selected.bedId))
        : null;
  const selectedBedIsLocked = Boolean(
    selected && findParentRoom(selected, objects, beds),
  );
  const changeSelected = (key, value) =>
    setObjects((items) => {
      const item = items.find((entry) => entry.id === selectedId);
      if (!item) return items;
      let nextValue = value;
      if (key !== "label") {
        nextValue = Number(value);
        if (!Number.isFinite(nextValue)) return items;
        if (key === "width") nextValue = Math.max(16, nextValue);
        if (key === "height") nextValue = Math.max(12, nextValue);
        if (key === "fontSize") nextValue = Math.max(8, Math.min(48, nextValue));
        if (key === "sides") nextValue = Math.max(3, Math.min(12, nextValue));
      }
      const next = { ...item, [key]: nextValue };
      if (item.type === "ROOM")
        return applyRoomTransform(items, item, item, next);
      return items.map((entry) =>
        entry.id === selectedId ? next : entry,
      );
    });
  const changeCanvas = (key, value) => {
    const next = Math.round(Number(value));
    if (!Number.isFinite(next)) return;
    const clamped = Math.min(10000, Math.max(0, next));
    setDraft((current) => ({ ...current, [key]: clamped }));
  };
  const rotateCanvas = (angle) => {
    if (!draft) return;
    const nextWidth = draft.height;
    const nextHeight = draft.width;
    setDraft((current) => {
      if (!current) return current;
      const width = current.width;
      const height = current.height;
      const clockwise = angle > 0;
      return {
        ...current,
        width: height,
        height: width,
        objects: current.objects.map((object) => ({
          ...object,
          x: clockwise ? height - object.y : object.y,
          y: clockwise ? object.x : width - object.x,
          rotation: ((((object.rotation ?? 0) + angle) % 360) + 360) % 360,
        })),
      };
    });
    fitMap(nextWidth, nextHeight);
  };
  const reorder = (direction) => {
    const current = selected?.zIndex ?? 0;
    setObjects((items) =>
      items.map((item) =>
        item.id === selectedId
          ? {
              ...item,
              zIndex:
                direction === "front"
                  ? Math.max(...items.map((entry) => entry.zIndex ?? 0)) + 1
                  : direction === "back"
                    ? Math.min(...items.map((entry) => entry.zIndex ?? 0)) - 1
                    : current + (direction === "forward" ? 1 : -1),
            }
          : item,
      ),
    );
  };

  return (
    <MainLayout>
      <div className="dashboard floor-map-page">
        <div className="dashboard-header">
          <div className="dashboard-header__text">
            <h1 className="dashboard-header__title">Map</h1>
            <p className="dashboard-header__subtitle">
              View and arrange rooms, beds, and floor features.
            </p>
          </div>
        </div>
        <div className="floor-map-toolbar">
          <label className="floor-map-select">
            <span>Floor</span>
            <select
              className="permission-role-selector"
              value={floorId}
              onChange={(event) => {
                if (
                  hasUnsavedChanges &&
                  !window.confirm("Discard your unsaved floor map changes?")
                )
                  return;
                setEditing(false);
                setDraft(null);
                const nextFloorId = event.target.value;
                setFloorId(nextFloorId);
                if (nextFloorId) loadFloorMap(nextFloorId);
              }}
            >
              <option value="">Select floor</option>
              {floors.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.locationName} · {item.name}
                </option>
              ))}
            </select>
          </label>
          <div className="floor-map-tools">
            {!editing && (
              <details className="floor-map-export" ref={exportFormatRef}>
                <summary
                  className="btn btn-neutral"
                  aria-disabled={!map || !canvasReady}
                  onClick={(event) => {
                    if (!map || !canvasReady) event.preventDefault();
                  }}
                >
                  Export map <i className="bi bi-chevron-down" />
                </summary>
                <div className="floor-map-export-menu">
                  <label>
                    Image width
                    <input
                      type="number"
                      min="640"
                      max="5000"
                      value={exportSize.width}
                      onChange={(event) => setExportSize((size) => ({ ...size, width: event.target.value }))}
                    />
                  </label>
                  <label>
                    Image height
                    <input
                      type="number"
                      min="480"
                      max="5000"
                      value={exportSize.height}
                      onChange={(event) => setExportSize((size) => ({ ...size, height: event.target.value }))}
                    />
                  </label>
                  {["PNG", "JPEG", "PDF"].map((format) => (
                    <button
                      key={format}
                      type="button"
                      disabled={!map || !canvasReady}
                      onClick={() => exportMap(format)}
                    >
                      {format}
                    </button>
                  ))}
                </div>
              </details>
            )}
            {editing ? (
              <>
                <button
                  className="btn btn-neutral"
                  type="button"
                  onClick={discard}
                >
                  Discard
                </button>
                <button
                  className="btn btn-primary"
                  type="button"
                  disabled={saving || !hasUnsavedChanges}
                  onClick={save}
                >
                  {saving ? "Saving…" : "Save"}
                </button>
              </>
            ) : (
              <FlexibleButton
                className="btn btn-primary"
                type="button"
                disabled={!map}
                permission="rooms.map.edit"
                onClick={beginEdit}
              >
                Edit map
              </FlexibleButton>
            )}
            <div className="floor-map-zoom">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => zoomBy(0.85)}
              >
                −
              </button>
              <span>{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => zoomBy(1.15)}
              >
                +
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  stageRef.current?.position({ x: 0, y: 0 });
                }}
              >
                Reset
              </button>
              <button type="button" onClick={() => fitMap()}>
                Fit
              </button>
            </div>
          </div>
        </div>
        {error && (
          <div
            className="floor-map-message floor-map-message--error"
            role="alert"
          >
            <span>{error}</span>
            <button
              type="button"
              className="btn btn-neutral"
              onClick={() => loadFloorMap(floorId)}
            >
              Reload map
            </button>
          </div>
        )}
        {notice && (
          <div className="floor-map-message" role="status">
            {notice}
          </div>
        )}
        {loading ? (
          <div className="floor-map-empty">Loading floor map…</div>
        ) : (
          map && (
            <>
              <div className="floor-map-heading">
                <div>
                  <h2>{floor?.name ?? "Floor map"}</h2>
                  <p>
                    {floor?.locationName} · {canvasWidth} × {canvasHeight} layout
                    units
                  </p>
                </div>
                <div className="floor-map-legend">
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--occupied" />
                    Occupied
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--booked" />
                    Booked
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--home_leave" />
                    Home leave
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--non-bookable" />
                    Non-bookable bed
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--vacant" />
                    Vacant
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--allocated" />
                    Allocated room
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--standard" />
                    Standard room
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--vip" />
                    VIP room
                  </span>
                  <span>
                    <i className="floor-map-swatch floor-map-swatch--other" />
                    Other
                  </span>
                </div>
              </div>
              <div
                className={`floor-map-workspace ${editing ? "is-editing" : ""} ${editorCollapsed ? "is-editor-collapsed" : ""}`}
              >
                <div className="floor-map-canvas-wrap">
                  <div
                    className="floor-map-canvas"
                    ref={stageHost}
                    aria-label="Floor map canvas"
                  />
                  {!objects.length && (
                    <div className="floor-map-canvas-empty">
                      {editing
                        ? "Add an object from the editor panel."
                        : "This floor map has no objects yet."}
                    </div>
                  )}
                </div>
                {editing && (
                  <aside
                    className={`floor-map-editor ${editorCollapsed ? "is-collapsed" : ""}`}
                  >
                    <div className="floor-map-editor-heading">
                      {!editorCollapsed && <h3>Map objects</h3>}
                      <button
                        type="button"
                        className="floor-map-editor-toggle"
                        aria-label={
                          editorCollapsed
                            ? "Expand map object panel"
                            : "Collapse map object panel"
                        }
                        aria-expanded={!editorCollapsed}
                        onClick={() =>
                          setEditorCollapsed((collapsed) => !collapsed)
                        }
                      >
                        <i
                          className={`bi ${editorCollapsed ? "bi-chevron-left" : "bi-chevron-right"}`}
                        />
                      </button>
                    </div>
                    {!editorCollapsed && (
                      <>
                        <div className="floor-map-add">
                          <label htmlFor="floor-map-add-type">Add object</label>
                          <select
                            id="floor-map-add-type"
                            className="permission-role-selector"
                            value={addType}
                            onChange={(event) => {
                              const type = event.target.value;
                              setAddType(type);
                              if (type && type !== "ROOM" && type !== "BED") {
                                addObject(type);
                                setAddType("");
                              }
                            }}
                          >
                            <option value="">Choose type…</option>
                            {OBJECT_TYPES.map((type) => (
                              <option key={type} value={type}>
                                {type[0] + type.slice(1).toLowerCase()}
                              </option>
                            ))}
                          </select>
                          {(addType === "ROOM" || addType === "BED") && (
                            <select
                              className="permission-role-selector"
                              aria-label={`Select existing ${addType.toLowerCase()}`}
                              value=""
                              onChange={(event) => {
                                const entity = (
                                  addType === "ROOM" ? availableRooms : beds
                                ).find(
                                  (item) => item.id === event.target.value,
                                );
                                if (entity) addObject(addType, entity);
                                setAddType("");
                              }}
                            >
                              <option value="">
                                Choose existing {addType.toLowerCase()}…
                              </option>
                              {(addType === "ROOM" ? availableRooms : beds).map(
                                (item) => (
                                  <option key={item.id} value={item.id}>
                                    {addType === "ROOM"
                                      ? roomOptionLabel(item)
                                      : displayName(item)}
                                  </option>
                                ),
                              )}
                            </select>
                          )}
                        </div>
                        <div className="floor-map-add">
                          <label htmlFor="floor-map-draw-shape">Draw shape</label>
                          <select
                            id="floor-map-draw-shape"
                            className="permission-role-selector"
                            value={drawingShape}
                            onChange={(event) => setDrawingShape(event.target.value)}
                          >
                            <option value="">Choose shape</option>
                            {DRAW_SHAPES.map((shape) => (
                              <option key={shape} value={shape}>
                                {shape[0] + shape.slice(1).toLowerCase()}
                              </option>
                            ))}
                          </select>
                          {drawingShape && <p className="muted">Drag on the map to draw a {drawingShape.toLowerCase()}.</p>}
                        </div>

                        {selected ? (
                          <>
                            <div className="floor-map-editor-section">
                              <h4>Selected object</h4>
                              <p>
                                <strong>Type:</strong> {selected.type}
                              </p>
                              {selectedEntity && (
                                <p>
                                  <strong>
                                    {selected.type === "ROOM" ? "Room" : "Bed"}:
                                  </strong>{" "}
                                  {displayName(selectedEntity)}
                                </p>
                              )}
                              {selected.type === "ROOM" &&
                                selectedEntity?.allocation && (
                                  <p>
                                    <strong>Allocated for:</strong>{" "}
                                    {selectedEntity.allocation.purpose}
                                  </p>
                                )}
                              {selected.type === "LABEL" && (
                                <>
                                  <label>
                                    Label
                                    <input
                                      className="form-control"
                                      value={selected.label ?? ""}
                                      onChange={(event) => changeSelected("label", event.target.value)}
                                    />
                                  </label>
                                  <label>
                                    Font size
                                    <input className="form-control" type="number" min="8" max="48" value={selected.fontSize ?? 12} onChange={(event) => changeSelected("fontSize", event.target.value)} />
                                  </label>
                                  {selected.shape && selected.label && (
                                    <button type="button" className="btn btn-neutral" onClick={() => changeSelected("label", "")}>Remove label</button>
                                  )}
                                  {selected.shape === "POLYGON" && (
                                    <label>
                                      Polygon sides
                                      <input className="form-control" type="number" min="3" max="12" value={selected.sides ?? 6} onChange={(event) => changeSelected("sides", event.target.value)} />
                                    </label>
                                  )}
                                </>
                              )}
                              {["x", "y", "width", "height", "rotation"].map(
                                (key) => (
                                  <label key={key}>
                                    {key === "rotation"
                                      ? "Rotation (°)"
                                      : key[0].toUpperCase() + key.slice(1)}
                                    <input
                                      className="form-control"
                                      type="number"
                                      min={
                                        key === "width" || key === "height"
                                          ? 12
                                          : undefined
                                      }
                                      value={selected[key] ?? 0}
                                      disabled={selectedBedIsLocked}
                                      onChange={(event) =>
                                        changeSelected(key, event.target.value)
                                      }
                                    />
                                  </label>
                                ),
                              )}
                              <div className="floor-map-layer-actions">
                                <button
                                  type="button"
                                  className="btn btn-neutral"
                                  onClick={() => reorder("forward")}
                                >
                                  Bring forward
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-neutral"
                                  onClick={() => reorder("backward")}
                                >
                                  Send backward
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-neutral"
                                  onClick={() => reorder("front")}
                                >
                                  To front
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-neutral"
                                  onClick={() => reorder("back")}
                                >
                                  To back
                                </button>
                              </div>
                              <button
                                type="button"
                                className="btn btn-danger"
                                onClick={() => {
                                  setObjects((items) => {
                                    const target = items.find(
                                      (item) => item.id === selectedId,
                                    );
                                    if (!target) return items;
                                    return items.filter(
                                      (item) =>
                                        item.id !== selectedId &&
                                        !(
                                          target.type === "ROOM" &&
                                          item.type === "BED" &&
                                          item.parentRoomId === target.roomId
                                        ),
                                    );
                                  });
                                  setSelectedId(null);
                                }}
                              >
                                Delete object
                              </button>
                            </div>
                          </>
                        ) : (
                          <p className="muted">
                            Select an object on the map to view its properties.
                          </p>
                        )}
                        <div className="floor-map-editor-section">
                          <h4>Canvas</h4>
                          <label>
                            Width
                            <input
                              className="form-control"
                              type="number"
                              min="0"
                              max="10000"
                              value={draft.width}
                              onChange={(event) =>
                                changeCanvas("width", event.target.value)
                              }
                            />
                          </label>
                          <label>
                            Height
                            <input
                              className="form-control"
                              type="number"
                              min="0"
                              max="10000"
                              value={draft.height}
                              onChange={(event) =>
                                changeCanvas("height", event.target.value)
                              }
                            />
                          </label>
                          <div className="floor-map-layer-actions">
                            <button
                              type="button"
                              className="btn btn-neutral"
                              onClick={() => rotateCanvas(-90)}
                            >
                              Rotate left 90°
                            </button>
                            <button
                              type="button"
                              className="btn btn-neutral"
                              onClick={() => rotateCanvas(90)}
                            >
                              Rotate right 90°
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </aside>
                )}
              </div>
            </>
          )
        )}
      </div>
      <BookingTooltip
        ref={tooltipRef}
        booking={editing ? null : hoveredBooking}
        position={tooltipPosition}
      />
    </MainLayout>
  );
}
