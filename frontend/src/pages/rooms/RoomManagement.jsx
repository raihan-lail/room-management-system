
import MainLayout from "../../components/MainLayout";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";

import apiRequest from "../../api/client";
import TableRowActions from "../../components/TableRowActions";
import AddModal from "../../components/modals/AddModal";
import ConfirmModal from "../../components/modals/ConfirmModal";
import ImportModal from "../../components/modals/ImportModal";
import ExportModal from "../../components/modals/ExportModal";
import { buildRoomSchema } from "../../components/modals/addFormSchemas";
import FlexibleButton from "../../components/FlexibleButtons";
import PageSizeSelect from "../../components/PageSizeSelect";
import useAuth from "../../contexts/useAuth";
import { COUNTRIES } from "../../data/countries";


const PAGE_SIZE = 10;
const getTodayDate = () => {
  const today = new Date();
  const offset = today.getTimezoneOffset();
  return new Date(today.getTime() - offset * 60_000).toISOString().slice(0, 10);
};

const VIEW_MODES = [
  { id: "room", label: "Rooms", icon: "bi-door-closed" },
  { id: "bed", label: "Beds", icon: "bi-list-ul" },
];

const BED_STATUSES = [
  { value: "VACANT", label: "Vacant" },
  { value: "BOOKED", label: "Booked" },
  { value: "OCCUPIED", label: "Occupied" },
  { value: "HOME_LEAVE", label: "Home Leave" },
  { value: "ALLOCATED", label: "Allocated" },
];

function getRoomList(response) {
  if (Array.isArray(response?.rooms)) return response.rooms;
  if (Array.isArray(response?.data)) return response.data;
  return [];
}

function getBedList(response) {
  if (Array.isArray(response?.beds)) return response.beds;
  if (Array.isArray(response?.data)) return response.data;
  return [];
}

function getPagination(response, currentPage, pageSize) {
  const pagination = response?.pagination ?? response?.meta ?? {};

  return {
    page: Number(pagination.page ?? currentPage),
    pageSize: Number(pagination.pageSize ?? pageSize),
    total: Number(pagination.total ?? 0),
    totalPages: Math.max(
      1,
      Number(
        pagination.totalPages ??
          Math.ceil((pagination.total ?? 0) / pageSize)
      )
    ),
  };
}

function mapRoomToForm(room) {
  return {
    ...room,
    name: room.name ?? "",
    locationId: room.floor?.location?.id ?? "",
    floorId: room.floorId ?? room.floor?.id ?? "",
    description: room.description ?? "",
    row: room.row ?? "",
    isBookable: room.isBookable === false ? "No" : "Yes",
    numberOfBeds: getRoomBedCount(room),
  };
}

function getRoomLocation(room) {
  return (
    room.floor?.location?.name ??
    room.location?.name ??
    room.location ??
    "-"
  );
}
function getRoomBeds(room) {
  return Array.isArray(room.beds) ? room.beds : [];
}

function getBookableLabel(room) {
  return room?.isBookable ? "Yes" : "No";
}

function getRoomBedCount(room) {
  return room._count?.beds ?? getRoomBeds(room).length;
}

export default function RoomManagement() {
  const { hasPermission } = useAuth();

  const [roomList, setRoomList] = useState([]);
  const [locations, setLocations] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    totalPages: 1,
  });

  const [bedList, setBedList] = useState([]);
  const [bedPagination, setBedPagination] = useState({
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    totalPages: 1,
  });

  const [currentPage, setCurrentPage] = useState(1);
  const [bedPage, setBedPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [bedStatus, setBedStatus] = useState("");
  const [bedDate, setBedDate] = useState(getTodayDate);
  const [filterLocationId, setFilterLocationId] = useState("");
  const [filterFloorId, setFilterFloorId] = useState("");
  const [viewMode, setViewMode] = useState("room");
  const [search, setSearch] = useState("");
  const [sortConfig, setSortConfig] = useState({
    key: null,
    direction: "asc",
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [editingRow, setEditingRow] = useState(null);
  const [deletingRow, setDeletingRow] = useState(null);
  const [selectedRoomIds, setSelectedRoomIds] = useState([]);
  const [isSelectingAll, setIsSelectingAll] = useState(false);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [expandedRooms, setExpandedRooms] = useState([]);
  const [selectedBed, setSelectedBed] = useState(null);
  const [bedBooking, setBedBooking] = useState(null);
  const [bedBookingLoading, setBedBookingLoading] = useState(false);
  const [bedBookingError, setBedBookingError] = useState("");

  const loadLocations = useCallback(async () => {
    try {
      const response = await apiRequest("/api/location");
      setLocations(response?.data ?? []);
    } catch (err) {
      setError(err.message || "Failed to load locations.");
    }
  }, []);

  const loadRooms = useCallback(async () => {
    setLoading(true);
    setError("");
    setSelectedRoomIds([]);

    try {
      const params = new URLSearchParams({
        page: String(currentPage),
        pageSize: String(pageSize),
        search: search.trim(),
      });

      if (filterLocationId) {
        params.set("locationId", filterLocationId);
      }

      if (filterFloorId) {
        params.set("floorId", filterFloorId);
      }

      const response = await apiRequest(
        `/api/rooms?${params.toString()}`
      );

      const rooms = getRoomList(response);
      const pageInfo = getPagination(response, currentPage, pageSize);

      setRoomList(rooms);
      setPagination(pageInfo);

      // Protect against a stale page after deletion or filtering.
      if (pageInfo.totalPages > 0 && currentPage > pageInfo.totalPages) {
        setCurrentPage(pageInfo.totalPages);
      }
    } catch (err) {
      setError(err.message || "Failed to load rooms.");
      setRoomList([]);
    } finally {
      setLoading(false);
    }
  }, [currentPage, pageSize, search, filterLocationId, filterFloorId]);

  const loadBeds = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const params = new URLSearchParams({
        page: String(bedPage),
        pageSize: String(pageSize),
        search: search.trim(),
        date: bedDate,
      });

      if (bedStatus) {
        params.set("status", bedStatus);
      }

      if (filterLocationId) {
        params.set("locationId", filterLocationId);
      }

      if (filterFloorId) {
        params.set("floorId", filterFloorId);
      }

      const response = await apiRequest(`/api/bed?${params.toString()}`);

      const beds = getBedList(response);
      const pageInfo = getPagination(response, bedPage, pageSize);

      setBedList(beds);
      setBedPagination(pageInfo);

      // Protect against a stale page after filtering.
      if (pageInfo.totalPages > 0 && bedPage > pageInfo.totalPages) {
        setBedPage(pageInfo.totalPages);
      }
    } catch (err) {
      setError(err.message || "Failed to load beds.");
      setBedList([]);
    } finally {
      setLoading(false);
    }
  }, [bedPage, pageSize, search, bedStatus, bedDate, filterLocationId, filterFloorId]);

  useEffect(() => {
    if (viewMode !== "room") return undefined;

    const timer = window.setTimeout(() => {
      loadRooms();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [viewMode, loadRooms]);

  useEffect(() => {
    if (viewMode !== "bed") return undefined;

    const timer = window.setTimeout(() => {
      loadBeds();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [viewMode, loadBeds]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadLocations();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadLocations]);

  const roomSchema = useMemo(
    () => buildRoomSchema(locations),
    [locations]
  );

  const locationFilterOptions = useMemo(
    () =>
      locations.map((location) => ({
        value: location.id,
        label: location.name,
      })),
    [locations]
  );

  const floorFilterOptions = useMemo(() => {
    const scopedLocations = filterLocationId
      ? locations.filter((location) => location.id === filterLocationId)
      : locations;

    return scopedLocations.flatMap((location) =>
      (location.floors ?? [])
        .filter((floor) => floor.isActive !== false)
        .map((floor) => ({
          value: floor.id,
          label: filterLocationId
            ? floor.name
            : `${location.name} · ${floor.name}`,
        }))
    );
  }, [locations, filterLocationId]);

  const bedExportFilterFields = useMemo(() => {
    const locationOptions = locations.map((location) => ({
      value: location.id,
      label: location.name,
    }));

    const floorOptions = locations.flatMap((location) =>
      (location.floors ?? [])
        .filter((floor) => floor.isActive !== false)
        .map((floor) => ({
          value: floor.id,
          label: `${location.name} · ${floor.name}`,
        }))
    );

    return [
      { name: "search", label: "Search", type: "search", placeholder: "Bed, room, description..." },
      { name: "date", label: "Status as of", type: "date" },
      { name: "status", label: "Bed Status", type: "checkboxes", options: BED_STATUSES },
      { name: "nationality", label: "Nationality", type: "select", placeholderOption: "All nationalities", searchable: true, searchPlaceholder: "Search country...", options: COUNTRIES.map((country) => ({ value: country, label: country })) },
      { name: "locationId", label: "Location", type: "select", placeholderOption: "All locations", options: locationOptions },
      { name: "floorId", label: "Floor", type: "select", placeholderOption: "All floors", options: floorOptions },
      { name: "roomName", label: "Room Name" },
      { name: "bedName", label: "Bed Name" },
      {
        name: "isActive",
        label: "Active",
        type: "select",
        placeholderOption: "All beds",
        options: [
          { value: "true", label: "Active" },
          { value: "false", label: "Inactive" },
        ],
      },
    ];
  }, [locations]);

  const handleAddRoom = async (values) => {
    setSaving(true);
    setError("");

    try {
      const payload = {
        floorId: values.floorId,
        name: values.name?.trim(),
        type: values.type,
        description: values.description ?? null,
        row: values.row ?? null,
        isBookable: values.isBookable === "Yes",
        numberOfBeds: Number(values.numberOfBeds ?? 1),
      };

      await apiRequest("/api/rooms", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      setIsAddModalOpen(false);
      setCurrentPage(1);

      // Refresh explicitly because the page may not have changed.
      if (currentPage === 1) {
        await loadRooms();
      }
    } catch (err) {
      setError(err.message || "Failed to create room.");
    } finally {
      setSaving(false);
    }
  };

  const handleEditRoom = async (values) => {
    if (!editingRow?.id) return;

    setSaving(true);
    setError("");

    try {
      const payload = {
        ...(values.floorId ? { floorId: values.floorId } : {}),
        name: values.name?.trim(),
        type: values.type,
        description: values.description ?? null,
        row: values.row ?? null,
        isBookable: values.isBookable === "Yes",
        numberOfBeds: Number(values.numberOfBeds),
      };

      await apiRequest(`/api/rooms/${editingRow.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });

      setEditingRow(null);
      await loadRooms();
    } catch (err) {
      setError(err.message || "Failed to update room.");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRoom = async () => {
    if (!deletingRow?.id) return;

    setSaving(true);
    setError("");

    try {
      await apiRequest(`/api/rooms/${deletingRow.id}`, {
        method: "DELETE",
      });

      setDeletingRow(null);

      // Reload the previous page if its last room was deleted.
      if (roomList.length === 1 && currentPage > 1) {
        setCurrentPage((page) => page - 1);
      } else {
        await loadRooms();
      }
    } catch (err) {
      setError(err.message || "Failed to delete room.");
    } finally {
      setSaving(false);
    }
  };

  const handleBulkDeleteRooms = async () => {
    if (!selectedRoomIds.length) return;

    const roomIds = [...selectedRoomIds];
    setSaving(true);
    setError("");

    try {
      const results = await Promise.allSettled(
        roomIds.map((id) =>
          apiRequest(`/api/rooms/${id}`, { method: "DELETE" }),
        ),
      );
      const deletedCount = results.filter(
        (result) => result.status === "fulfilled",
      ).length;
      const failedCount = results.length - deletedCount;
      const firstFailure = results.find((result) => result.status === "rejected");

      setIsBulkDeleteOpen(false);
      setSelectedRoomIds([]);

      if (currentPage === 1) {
        await loadRooms();
      } else {
        setCurrentPage(1);
      }
      if (failedCount) {
        setError(
          `${deletedCount} room${deletedCount === 1 ? "" : "s"} deleted; ${failedCount} could not be deleted. ${firstFailure?.reason?.message || "Resolve their booking records or allocations and retry."}`,
        );
      }
    } catch (err) {
      setError(err.message || "Failed to delete selected rooms.");
    } finally {
      setSaving(false);
    }
  };

  const handleRoomsImported = useCallback(async () => {
    setCurrentPage(1);
    setBedPage(1);

    // Reload explicitly because the page may not have changed.
    if (viewMode === "bed") {
      if (bedPage === 1) {
        await loadBeds();
      }

      return;
    }

    if (currentPage === 1) {
      await loadRooms();
    }
  }, [viewMode, currentPage, bedPage, loadBeds, loadRooms]);

  const handleSearchChange = (value) => {
    setSearch(value);
    setSelectedRoomIds([]);
    setCurrentPage(1);
    setBedPage(1);
  };

  const handleBedStatusChange = (value) => {
    setBedStatus(value);
    setBedPage(1);
  };

  const handleBedDateChange = (value) => {
    setBedDate(value || getTodayDate());
    setBedPage(1);
  };

  const handleLocationFilterChange = (value) => {
    setFilterLocationId(value);
    setSelectedRoomIds([]);

    // Drop a floor filter that no longer belongs to the selected location.
    if (value) {
      const location = locations.find((item) => item.id === value);
      const floorStillValid = (location?.floors ?? []).some(
        (floor) => floor.id === filterFloorId
      );

      if (!floorStillValid) {
        setFilterFloorId("");
      }
    }

    setCurrentPage(1);
    setBedPage(1);
  };

  const handleFloorFilterChange = (value) => {
    setFilterFloorId(value);
    setSelectedRoomIds([]);
    setCurrentPage(1);
    setBedPage(1);
  };

  const handleViewModeChange = (mode) => {
    setViewMode(mode);
    setSelectedRoomIds([]);

    if (mode === "bed") {
      setBedPage(1);
    } else {
      setCurrentPage(1);
    }
  };

  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction:
        prev.key === key && prev.direction === "asc" ? "desc" : "asc",
    }));
  };

  const toggleRoomExpanded = (roomId) => {
    setExpandedRooms((prev) =>
      prev.includes(roomId)
        ? prev.filter((id) => id !== roomId)
        : [...prev, roomId]
    );
  };

  // Sorting applies to the current server-returned page.
  const sortedRooms = useMemo(() => {
    if (!sortConfig.key) return roomList;

    return [...roomList].sort((a, b) => {
      const getValue = (room) => {
        switch (sortConfig.key) {
          case "name":
            return room.name;
          case "location":
            return getRoomLocation(room);
          case "status":
            return room.status ?? "";
          default:
            return "";
        }
      };

      const aValue = String(getValue(a) ?? "").toLowerCase();
      const bValue = String(getValue(b) ?? "").toLowerCase();

      const result = aValue.localeCompare(bValue, undefined, {
        numeric: true,
      });

      return sortConfig.direction === "asc" ? result : -result;
    });
  }, [roomList, sortConfig]);

  const selectedRoomIdSet = useMemo(
    () => new Set(selectedRoomIds),
    [selectedRoomIds],
  );
  const allRoomsSelected =
    pagination.total > 0 && selectedRoomIds.length === pagination.total;
  const someRoomsSelected = selectedRoomIds.length > 0 && !allRoomsSelected;

  const toggleRoomSelection = (id) => {
    setSelectedRoomIds((previous) =>
      previous.includes(id)
        ? previous.filter((selectedId) => selectedId !== id)
        : [...previous, id],
    );
  };

  const toggleAllRooms = async () => {
    if (allRoomsSelected) {
      setSelectedRoomIds([]);
      return;
    }

    setIsSelectingAll(true);
    setError("");

    try {
      const params = new URLSearchParams({
        idsOnly: "true",
        search: search.trim(),
      });

      if (filterLocationId) params.set("locationId", filterLocationId);
      if (filterFloorId) params.set("floorId", filterFloorId);

      const response = await apiRequest(`/api/rooms?${params.toString()}`);

      setSelectedRoomIds(Array.isArray(response?.ids) ? response.ids : []);
    } catch (err) {
      setError(err.message || "Failed to select all rooms.");
    } finally {
      setIsSelectingAll(false);
    }
  };

  // Sorting applies to the current server-returned bed page.
  const sortedBeds = useMemo(() => {
    if (!sortConfig.key) return bedList;

    return [...bedList].sort((a, b) => {
      const getValue = (bed) => {
        switch (sortConfig.key) {
          case "name":
            return bed.room?.name ?? "";
          case "location":
            return getRoomLocation(bed.room ?? {});
          case "status":
            return bed.status ?? "";
          default:
            return "";
        }
      };

      const aValue = String(getValue(a) ?? "").toLowerCase();
      const bValue = String(getValue(b) ?? "").toLowerCase();

      const result = aValue.localeCompare(bValue, undefined, {
        numeric: true,
      });

      return sortConfig.direction === "asc" ? result : -result;
    });
  }, [bedList, sortConfig]);

  const bedViewRows = useMemo(
    () =>
      sortedBeds.map((bed) => ({
        rowKey: bed.id,
        room: bed.room ?? null,
        bed,
      })),
    [sortedBeds]
  );

  const openBedBooking = useCallback(async (bed) => {
    setSelectedBed(bed);
    setBedBooking(null);
    setBedBookingError("");
    setBedBookingLoading(true);

    try {
      const params = new URLSearchParams({
        bedId: bed.id,
        limit: "20",
      });

      const listResponse = await apiRequest(
        `/api/booking?${params.toString()}`
      );
      const bookings = Array.isArray(listResponse?.data)
        ? listResponse.data
        : [];

      const activeBooking =
        bookings.find((booking) =>
          ["BOOKED", "OCCUPIED", "HOME_LEAVE"].includes(booking.status)
        ) ?? bookings.at(-1);

      if (!activeBooking?.id) return;

      const detailResponse = await apiRequest(
        `/api/booking/${activeBooking.id}`
      );

      setBedBooking(detailResponse?.data ?? null);
    } catch (err) {
      setBedBookingError(
        err.message || "Failed to load the booking for this bed."
      );
    } finally {
      setBedBookingLoading(false);
    }
  }, []);

  const closeBedBooking = () => {
    setSelectedBed(null);
    setBedBooking(null);
    setBedBookingError("");
    setBedBookingLoading(false);
  };

  const activePage = viewMode === "bed" ? bedPage : currentPage;
  const activePagination =
    viewMode === "bed" ? bedPagination : pagination;
  const setActivePage =
    viewMode === "bed" ? setBedPage : setCurrentPage;

  const startRow =
    activePagination.total === 0
      ? 0
      : (activePagination.page - 1) * activePagination.pageSize + 1;

  const endRow = Math.min(
    activePagination.page * activePagination.pageSize,
    activePagination.total
  );

  const selectedBooking = bedBooking;
  const formatBookingValue = (value) => {
    if (value === null || value === undefined || value === "") return "-";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (typeof value === "object") return JSON.stringify(value, null, 2);
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
      return new Date(value).toLocaleString();
    }
    return String(value);
  };

  return (
    <MainLayout>
      <div className="dashboard">
        <div className="dashboard-header">
          <div className="dashboard-header__text">
            <h1 className="dashboard-header__title">Room Management</h1>
            <p className="dashboard-header__subtitle">
              Manage rooms, floors, and beds.
            </p>
          </div>
        </div>

        <div className="bookings-toolbar form-actions room-toolbar">
          <div className="bookings-toolbar__filters">
            <label className="history-search">
              <i className="bi bi-search" aria-hidden="true" />
              <input
                type="search"
                aria-label={viewMode === "bed" ? "Search beds" : "Search rooms"}
                placeholder={
                  viewMode === "bed"
                    ? "Search by bed, room, description..."
                    : "Search by room number, location, description..."
                }
                value={search}
                onChange={(event) => handleSearchChange(event.target.value)}
              />
            </label>

            <label className="calendar-date-filter">
              <span>Location</span>
              <select
                aria-label="Filter by location"
                value={filterLocationId}
                onChange={(event) =>
                  handleLocationFilterChange(event.target.value)
                }
              >
                <option value="">All locations</option>
                {locationFilterOptions.map((location) => (
                  <option key={location.value} value={location.value}>
                    {location.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="calendar-date-filter">
              <span>Floor</span>
              <select
                aria-label="Filter by floor"
                value={filterFloorId}
                onChange={(event) =>
                  handleFloorFilterChange(event.target.value)
                }
              >
                <option value="">All floors</option>
                {floorFilterOptions.map((floor) => (
                  <option key={floor.value} value={floor.value}>
                    {floor.label}
                  </option>
                ))}
              </select>
            </label>

            {viewMode === "bed" && (
              <>
                <label className="calendar-date-filter">
                  <span>Date</span>
                  <input
                    type="date"
                    aria-label="View bed status for date"
                    value={bedDate}
                    onChange={(event) => handleBedDateChange(event.target.value)}
                  />
                </label>
                <label className="calendar-date-filter">
                  <span>Status</span>
                  <select
                    aria-label="Filter beds by status"
                    value={bedStatus}
                    onChange={(event) =>
                      handleBedStatusChange(event.target.value)
                    }
                  >
                    <option value="">All</option>
                    {BED_STATUSES.map((status) => (
                      <option key={status.value} value={status.value}>
                        {status.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>

          <div className="bookings-toolbar__actions">
            <div
              className="frontdesk-segments"
              role="tablist"
              aria-label="Room view mode"
            >
              {VIEW_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === mode.id}
                  className={`frontdesk-segment ${viewMode === mode.id ? "is-active" : ""}`}
                  onClick={() => handleViewModeChange(mode.id)}
                >
                  <i className={`bi ${mode.icon}`} aria-hidden="true" />
                  {mode.label}
                </button>
              ))}
            </div>

            {viewMode === "room" && selectedRoomIds.length > 0 && (
              <FlexibleButton
                permission="rooms.manage"
                className="btn btn-danger"
                onClick={() => setIsBulkDeleteOpen(true)}
                disabled={saving || loading}
              >
                <i className="bi bi-trash" aria-hidden="true" />
                Delete Selected ({selectedRoomIds.length})
              </FlexibleButton>
            )}

            <FlexibleButton
              permission="rooms.manage"
              className="btn btn-primary"
              onClick={() => setIsAddModalOpen(true)}
              disabled={saving}
            >
              <i className="bi bi-plus-lg" aria-hidden="true" />
              New Room
            </FlexibleButton>

            <FlexibleButton
              permission="rooms.manage"
              className="btn btn-neutral"
              onClick={() => setIsImportModalOpen(true)}
              disabled={saving}
            >
              <i className="bi bi-file-earmark-excel" aria-hidden="true" />
              Bulk Import
            </FlexibleButton>


              <FlexibleButton
                permission="rooms.export"
                className="btn btn-neutral"
                onClick={() => setIsExportModalOpen(true)}
                disabled={saving}
              >
                <i className="bi bi-file-earmark-excel" aria-hidden="true" />
                Export
              </FlexibleButton>
            
          </div>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            {error}
          </div>
        )}

        <section className="table-card content">
          <div className="office-table-wrapper">
            {viewMode === "room" ? (
              <table className="office-table office-table--expandable">
              <thead>
                <tr>
                  {hasPermission("rooms.manage") && (
                    <th className="table-col-check">
                      <input
                        type="checkbox"
                        className="table-checkbox"
                        aria-label="Select all rooms"
                        checked={allRoomsSelected}
                        disabled={loading || pagination.total === 0 || saving || isSelectingAll}
                        onChange={toggleAllRooms}
                        ref={(element) => {
                          if (element) element.indeterminate = someRoomsSelected;
                        }}
                      />
                    </th>
                  )}
                  <th className="table-col-no">No</th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("name")}
                    >
                      Room Number
                      <i className="bi bi-sort-alpha-down" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("location")}
                    >
                      Location
                      <i className="bi bi-sort-alpha-down" />
                    </button>
                  </th>
                  <th>Floor</th>
                  <th>Description</th>
                  <th>Type</th>
                  <th>Beds</th>
                  <th>Bookable?</th>
                  <th>Action</th>
                </tr>
              </thead>

              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={hasPermission("rooms.manage") ? 10 : 9} className="muted">
                      Loading rooms...
                    </td>
                  </tr>
                ) : sortedRooms.length === 0 ? (
                  <tr>
                    <td colSpan={hasPermission("rooms.manage") ? 10 : 9} className="muted">
                      No rooms found.
                    </td>
                  </tr>
                ) : (
                  sortedRooms.map((room, index) => {
                    const beds = getRoomBeds(room);
                    const bedCount = getRoomBedCount(room);
                    const isExpanded = expandedRooms.includes(room.id);

                    return (
                      <Fragment key={room.id}>
                        <tr className={isExpanded ? "is-expanded" : ""}>
                          {hasPermission("rooms.manage") && (
                            <td className="table-col-check">
                              <input
                                type="checkbox"
                                className="table-checkbox"
                                aria-label={`Select room ${room.name || ""}`}
                                checked={selectedRoomIdSet.has(room.id)}
                                disabled={saving || loading}
                                onChange={() => toggleRoomSelection(room.id)}
                              />
                            </td>
                          )}
                          <td className="table-col-no">
                            {startRow + index}
                          </td>
                          <td>
                            <strong>{room.name || "-"}</strong>
                          </td>
                          <td>{getRoomLocation(room)}</td>
                          <td>{room.floor.name || "-"}</td>
                          <td>{room.description || "-"}</td>
                          <td>{room.type || "-"}</td>
                          <td>
                            <div className="location-floors-cell">
                              <span className="location-floors-count">
                                {bedCount} bed(s)
                              </span>

                              {bedCount > 0 && (
                                <button
                                  type="button"
                                  className="location-floors-toggle"
                                  aria-expanded={isExpanded}
                                  aria-label={`${isExpanded ? "Hide" : "View"} beds for room ${room.name}`}
                                  onClick={() => toggleRoomExpanded(room.id)}
                                >
                                  <i
                                    className={
                                      isExpanded
                                        ? "bi bi-chevron-up"
                                        : "bi bi-chevron-down"
                                    }
                                    aria-hidden="true"
                                  />
                                  {isExpanded ? "Hide" : "View"}
                                </button>
                              )}
                            </div>
                          </td>
                          <td>{getBookableLabel(room)}</td>
                         
                          <td>
                            <TableRowActions
                              label="room"
                              rowLabel={room.name}
                              onEdit={() => setEditingRow(mapRoomToForm(room))}
                              onDelete={() => setDeletingRow(room)}
                            />
                          </td>
                        </tr>

                        {isExpanded && bedCount > 0 && (
                          <tr className="location-floors-row">
                            <td colSpan={hasPermission("rooms.manage") ? 10 : 9} className="location-floors-container">
                              <div className="location-floors-panel">
                                <p className="location-floors-panel__title">
                                  Beds — Room {room.name}
                                </p>

                                <ul className="location-floors-list">
                                  {beds.map((bed) => (
                                    <li
                                      key={bed.id}
                                      className="location-floors-item"
                                    >
                                      <div className="location-floors-item__text">
                                        <strong className="location-floors-item__name">
                                          {bed.name}
                                        </strong>
                                        <span className="location-floors-item__meta">
                                          {bed.status ?? "UNKNOWN"}
                                          {bed.description
                                            ? ` · ${bed.description}`
                                            : ""}
                                          {bed.isActive === false && (
                                            <span className="location-floors-badge">
                                              Inactive
                                            </span>
                                          )}
                                        </span>
                                      </div>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
            ) : (
              <table className="office-table">
                <thead>
                  <tr>
                    <th className="table-col-no">No</th>
                    <th>
                      <button
                        type="button"
                        className="table-sort"
                        onClick={() => handleSort("name")}
                      >
                        Room Number
                        <i className="bi bi-sort-alpha-down" />
                      </button>
                    </th>
                    <th>Room Type</th>
                    <th>Bed</th>
                    <th>
                      <button
                        type="button"
                        className="table-sort"
                        onClick={() => handleSort("location")}
                      >
                        Location
                        <i className="bi bi-sort-alpha-down" />
                      </button>
                    </th>
                    <th>Floor</th>
                    
                    <th>Description</th>
                    <th>Bed Status</th>
                    <th>Bookable?</th>
                    <th>Action</th>
                  </tr>
                </thead>

                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={10} className="muted">
                        Loading beds...
                      </td>
                    </tr>
                  ) : bedViewRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="muted">
                        No beds found.
                      </td>
                    </tr>
                  ) : (
                    bedViewRows.map(({ rowKey, room, bed }, index) => (
                      <tr key={rowKey}>
                        <td className="table-col-no">{startRow + index}</td>
                        <td>
                          <strong>{room?.name || "-"}</strong>
                        </td>
                        <td>{room?.type || "-"}</td>
                        <td>{bed.name || "-"}</td>
                        <td>{getRoomLocation(room ?? {})}</td>
                        <td>{room?.floor?.name || "-"}</td>
                        <td>{room?.description || "-"}</td>
                        <td>{bed.status || "-"}</td>
                        <td>{getBookableLabel(room)}</td>
                        <td>
                          {room ? (
                            <TableRowActions
                              label="room"
                              rowLabel={room.name}
                              onView={["BOOKED", "OCCUPIED", "HOME_LEAVE"].includes(bed.status) ? () => openBedBooking(bed) : undefined}
                              onEdit={() => setEditingRow(mapRoomToForm(room))}
                              onDelete={() => setDeletingRow(room)}
                            />
                          ) : (
                            <span className="muted">-</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>

          {selectedBed && (
            <div className="modal-overlay" role="presentation" onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeBedBooking();
            }}>
              <section className="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="bed-occupant-title">
                <div className="modal__header">
                  <h2 className="modal__title" id="bed-occupant-title">Bed booking details</h2>
                  <button type="button" className="modal__close" aria-label="Close" onClick={closeBedBooking}>
                    <i className="bi bi-x-lg" aria-hidden="true" />
                  </button>
                </div>
                {bedBookingLoading ? (
                  <p className="muted">Loading booking details...</p>
                ) : bedBookingError ? (
                  <p className="error-text">{bedBookingError}</p>
                ) : selectedBooking ? (
                  <>
                    <h3 className="detail-card__title">Booking</h3>
                    <div className="detail-grid">
                      {Object.entries({
                        "Booking ID": selectedBooking.bookingNumber,
                        "Resident ID": selectedBooking.residentId,
                        "Bed ID": selectedBooking.bedId,
                        Status: selectedBooking.status,
                        "Bed status": selectedBed.status,
                        "Room / Bed": `${selectedBed.room?.name || "-"} / ${selectedBed.name || "-"}`,
                        "Booking Start date": selectedBooking.startedAt,
                        "Booking End date": selectedBooking.endedAt,
                        "Checked in": selectedBooking.checkedInAt,
                        "Checked out": selectedBooking.checkedOutAt,
                        "Cancelled at": selectedBooking.cancelledAt,
                        "Archived at": selectedBooking.archivedAt,
                        "No-show at": selectedBooking.noShowAt,
                        "Cancellation reason": selectedBooking.cancellationReason,
                        Notes: selectedBooking.notes,
                        "Created at": selectedBooking.createdAt,
                        "Updated at": selectedBooking.updatedAt,
                      }).map(([label, value]) => (
                        <div key={label}>
                          <p className="detail-grid__label">{label}</p>
                          <p className="detail-grid__value">{formatBookingValue(value)}</p>
                        </div>
                      ))}
                    </div>
                    <h3 className="detail-card__title">Resident</h3>
                    <div className="detail-grid">
                      {Object.entries({
                        Name: selectedBooking.resident?.fullName,
                        Email: selectedBooking.resident?.email,
                        Phone: selectedBooking.resident?.phone,
                        Gender: selectedBooking.resident?.gender,
                        Nationality: selectedBooking.resident?.nationality,
                        "Meal type": selectedBooking.resident?.mealType,
                        Company: selectedBooking.resident?.company,
                        Department: selectedBooking.resident?.department,
                        Title: selectedBooking.resident?.title,
                        "Resident status": selectedBooking.resident?.status,
                      }).map(([label, value]) => (
                        <div key={label}>
                          <p className="detail-grid__label">{label}</p>
                          <p className="detail-grid__value">{formatBookingValue(value)}</p>
                        </div>
                      ))}
                    </div>
                    
                  </>
                ) : (
                  <p className="detail-grid__value">No booking record is available for this bed.</p>
                )}
              </section>
            </div>
          )}

          <div className="office-pagination">
            <span className="office-page-info">
              Showing {startRow}–{endRow} of {activePagination.total}{" "}
              {viewMode === "bed" ? "beds" : "rooms"}
            </span>

            <div className="office-page-nav">
              <PageSizeSelect
                value={pageSize}
                onChange={(size) => {
                  setPageSize(size);
                  setSelectedRoomIds([]);
                  setCurrentPage(1);
                  setBedPage(1);
                }}
              />

              <button
                type="button"
                className="btn btn-neutral"
                disabled={loading || activePage <= 1}
                onClick={() => {
                  setSelectedRoomIds([]);
                  setActivePage((page) => Math.max(1, page - 1));
                }}
              >
                <i className="bi bi-chevron-left" aria-hidden="true" />
                Prev
              </button>

              <span className="office-page-info">
                Page {activePagination.page} of {activePagination.totalPages}
              </span>

              <button
                type="button"
                className="btn btn-neutral"
                disabled={
                  loading || activePage >= activePagination.totalPages
                }
                onClick={() => {
                  setSelectedRoomIds([]);
                  setActivePage((page) =>
                    Math.min(activePagination.totalPages, page + 1)
                  );
                }}
              >
                Next
                <i className="bi bi-chevron-right" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </div>

      {isAddModalOpen && (
        <AddModal
          schema={roomSchema}
          onClose={() => setIsAddModalOpen(false)}
          onSubmit={handleAddRoom}
        />
      )}

      {isImportModalOpen && (
        <ImportModal
          title="Bulk Import Rooms"
          templatePath="/excel/room_import_template.xlsx"
          templateHint="Download the template, add your rooms, then upload the completed .xlsx file."
          endpoint="/api/rooms/import"
          entityLabel="Rooms"
          successMessage={(result) =>
            `${result.importedRooms ?? 0} room(s) and ${result.importedBeds ?? 0} bed(s) imported successfully.`
          }
          onClose={() => setIsImportModalOpen(false)}
          onImported={handleRoomsImported}
        />
      )}

      {isExportModalOpen && (
        <ExportModal
          title="Export Beds"
          endpoint="/api/bed/export"
          filename={() => `Beds Data - ${bedDate || getTodayDate()}.xlsx`}
          entityLabel="beds"
          filterFields={bedExportFilterFields}
          initialFilters={{ search, date: bedDate, status: bedStatus }}
          onClose={() => setIsExportModalOpen(false)}
        />
      )}

      {editingRow && (
        <AddModal
          schema={roomSchema}
          mode="edit"
          initialValues={editingRow}
          onClose={() => setEditingRow(null)}
          onSubmit={handleEditRoom}
        />
      )}

      {deletingRow && (
        <ConfirmModal
          title="Delete Room"
          message={`Delete room ${deletingRow.name || ""} and its beds and map objects? Rooms with booking records or allocations cannot be deleted.`}
          confirmLabel={saving ? "Deleting..." : "Delete"}
          danger
          onClose={() => !saving && setDeletingRow(null)}
          onConfirm={handleDeleteRoom}
        />
      )}

      {isBulkDeleteOpen && (
        <ConfirmModal
          title="Delete selected rooms"
          message={`Delete ${selectedRoomIds.length} selected rooms and their beds and map objects? Rooms with booking records or allocations will not be deleted.`}
          confirmLabel={saving ? "Deleting..." : "Delete Rooms"}
          danger
          onClose={() => !saving && setIsBulkDeleteOpen(false)}
          onConfirm={handleBulkDeleteRooms}
        />
      )}
    </MainLayout>
  );
}
