import { useCallback, useEffect, useMemo, useState } from "react";
import MainLayout from "../../components/MainLayout";
import TableRowActions from "../../components/TableRowActions";
import AddModal from "../../components/modals/AddModal";
import ConfirmModal from "../../components/modals/ConfirmModal";
import ImportModal from "../../components/modals/ImportModal";
import { buildRoomAllocationSchema } from "../../components/modals/addFormSchemas";
import FlexibleButton from "../../components/FlexibleButtons";
import useAuth from "../../contexts/useAuth";
import apiRequest from "../../api/client";
import PageSizeSelect from "../../components/PageSizeSelect";

const PAGE_SIZE = 10;

function getAllocationList(response) {
  if (Array.isArray(response?.allocations)) return response.allocations;
  if (Array.isArray(response?.data)) return response.data;
  return [];
}

function getRoomList(response) {
  if (Array.isArray(response?.rooms)) return response.rooms;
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

export default function RoomAllocation() {
  const { hasPermission } = useAuth();

  const [allocationList, setAllocationList] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [locations, setLocations] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    totalPages: 1,
  });

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [search, setSearch] = useState("");
  const [filterLocationId, setFilterLocationId] = useState("");
  const [filterFloorId, setFilterFloorId] = useState("");
  const [sortConfig, setSortConfig] = useState({
    key: null,
    direction: "asc",
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [editingRow, setEditingRow] = useState(null);
  const [deletingRow, setDeletingRow] = useState(null);
  const [selectedAllocationIds, setSelectedAllocationIds] = useState([]);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);

  const loadAllocations = useCallback(async () => {
    setLoading(true);
    setError("");
    setSelectedAllocationIds([]);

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
        `/api/room-allocation?${params.toString()}`
      );

      const allocations = getAllocationList(response);
      const pageInfo = getPagination(response, currentPage, pageSize);

      setAllocationList(allocations);
      setPagination(pageInfo);

      // Protect against a stale page after deletion or filtering.
      if (pageInfo.totalPages > 0 && currentPage > pageInfo.totalPages) {
        setCurrentPage(pageInfo.totalPages);
      }
    } catch (err) {
      setError(err.message || "Failed to load room allocations.");
      setAllocationList([]);
    } finally {
      setLoading(false);
    }
  }, [currentPage, pageSize, search, filterLocationId, filterFloorId]);

  const loadRooms = useCallback(async () => {
    try {
      // Allocations are only allowed for non-bookable rooms.
      const response = await apiRequest(
        "/api/rooms?isBookable=false&pageSize=100"
      );

      setRooms(
        getRoomList(response).filter((room) => room.isBookable === false)
      );
    } catch (err) {
      setError(err.message || "Failed to load rooms.");
    }
  }, []);

  const loadLocations = useCallback(async () => {
    try {
      const response = await apiRequest("/api/location");
      setLocations(response?.data ?? []);
    } catch (err) {
      setError(err.message || "Failed to load locations.");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadAllocations();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadAllocations]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadRooms();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadRooms]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadLocations();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadLocations]);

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

  const allocationSchema = useMemo(() => {
    const editingRoom = editingRow?.room;

    // Keep the current room selectable even if it is no
    // longer flagged as non-bookable.
    const roomOptions =
      editingRoom && !rooms.some((room) => room.id === editingRoom.id)
        ? [editingRoom, ...rooms]
        : rooms;

    return buildRoomAllocationSchema(roomOptions);
  }, [rooms, editingRow]);

  const handleAddAllocation = async (values) => {
    setSaving(true);
    setError("");

    try {
      await apiRequest("/api/room-allocation", {
        method: "POST",
        body: JSON.stringify({
          roomId: values.roomId,
          purpose: values.purpose?.trim(),
          description: values.description?.trim() || null,
          notes: values.notes?.trim() || null,
        }),
      });

      setIsAddModalOpen(false);
      setCurrentPage(1);

      // Refresh explicitly because the page may not have changed.
      if (currentPage === 1) {
        await loadAllocations();
      }
    } catch (err) {
      setError(err.message || "Failed to create room allocation.");
    } finally {
      setSaving(false);
    }
  };

  const handleEditAllocation = async (values) => {
    if (!editingRow?.id) return;

    setSaving(true);
    setError("");

    try {
      await apiRequest(`/api/room-allocation/${editingRow.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          roomId: values.roomId,
          purpose: values.purpose?.trim(),
          description: values.description?.trim() || null,
          notes: values.notes?.trim() || null,
        }),
      });

      setEditingRow(null);
      await loadAllocations();
    } catch (err) {
      setError(err.message || "Failed to update room allocation.");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAllocation = async () => {
    if (!deletingRow?.id) return;

    setSaving(true);
    setError("");

    try {
      await apiRequest(`/api/room-allocation/${deletingRow.id}`, {
        method: "DELETE",
      });

      setDeletingRow(null);

      // Reload the previous page if its last row was deleted.
      if (allocationList.length === 1 && currentPage > 1) {
        setCurrentPage((page) => page - 1);
      } else {
        await loadAllocations();
      }
    } catch (err) {
      setError(err.message || "Failed to delete room allocation.");
    } finally {
      setSaving(false);
    }
  };

  const handleBulkDeleteAllocations = async () => {
    if (!selectedAllocationIds.length) return;

    const ids = [...selectedAllocationIds];
    setSaving(true);
    setError("");
    try {
      const results = await Promise.allSettled(
        ids.map((id) =>
          apiRequest(`/api/room-allocation/${id}`, { method: "DELETE" }),
        ),
      );
      const deletedCount = results.filter(
        (result) => result.status === "fulfilled",
      ).length;
      const failedCount = results.length - deletedCount;
      const firstFailure = results.find((result) => result.status === "rejected");

      setIsBulkDeleteOpen(false);
      setSelectedAllocationIds([]);
      if (deletedCount === allocationList.length && currentPage > 1) {
        setCurrentPage((page) => page - 1);
      } else {
        await loadAllocations();
      }
      if (failedCount) {
        setError(
          `${deletedCount} allocation${deletedCount === 1 ? "" : "s"} deleted; ${failedCount} could not be deleted. ${firstFailure?.reason?.message || "Refresh the list and retry."}`,
        );
      }
    } catch (err) {
      setError(err.message || "Failed to delete selected allocations.");
    } finally {
      setSaving(false);
    }
  };

  const handleAllocationsImported = useCallback(async () => {
    setCurrentPage(1);

    if (currentPage === 1) {
      await loadAllocations();
    }
  }, [currentPage, loadAllocations]);

  const handleLocationFilterChange = (value) => {
    setFilterLocationId(value);
    setSelectedAllocationIds([]);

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
  };

  const handleFloorFilterChange = (value) => {
    setFilterFloorId(value);
    setSelectedAllocationIds([]);
    setCurrentPage(1);
  };

  const handleSearchChange = (value) => {
    setSearch(value);
    setSelectedAllocationIds([]);
    setCurrentPage(1);
  };

  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction:
        prev.key === key && prev.direction === "asc" ? "desc" : "asc",
    }));
  };

  // Sorting applies to the current server-returned page.
  const sortedAllocations = useMemo(() => {
    if (!sortConfig.key) return allocationList;

    return [...allocationList].sort((a, b) => {
      const getValue = (allocation) => {
        switch (sortConfig.key) {
          case "name":
            return allocation.room?.name ?? "";
          case "purpose":
            return allocation.purpose ?? "";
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
  }, [allocationList, sortConfig]);

  const selectedAllocationIdSet = useMemo(
    () => new Set(selectedAllocationIds),
    [selectedAllocationIds],
  );
  const allVisibleAllocationsSelected =
    sortedAllocations.length > 0 &&
    sortedAllocations.every((allocation) =>
      selectedAllocationIdSet.has(allocation.id),
    );
  const someVisibleAllocationsSelected =
    !allVisibleAllocationsSelected &&
    sortedAllocations.some((allocation) =>
      selectedAllocationIdSet.has(allocation.id),
    );

  const toggleAllocationSelection = (id) => {
    setSelectedAllocationIds((previous) =>
      previous.includes(id)
        ? previous.filter((selectedId) => selectedId !== id)
        : [...previous, id],
    );
  };

  const toggleAllVisibleAllocations = () => {
    if (allVisibleAllocationsSelected) {
      setSelectedAllocationIds((previous) =>
        previous.filter(
          (id) => !sortedAllocations.some((allocation) => allocation.id === id),
        ),
      );
      return;
    }
    setSelectedAllocationIds((previous) => [
      ...new Set([
        ...previous,
        ...sortedAllocations.map((allocation) => allocation.id),
      ]),
    ]);
  };

  const startRow =
    pagination.total === 0
      ? 0
      : (pagination.page - 1) * pagination.pageSize + 1;

  const endRow = Math.min(
    pagination.page * pagination.pageSize,
    pagination.total
  );

  const canManage = hasPermission("room-allocations.create");

  return (
    <MainLayout>
      <div className="dashboard">
        {/* HEADER */}
        <div className="dashboard-header">
          <div className="dashboard-header__text">
            <h1 className="dashboard-header__title">Room Allocations</h1>

            <p className="dashboard-header__subtitle">
              View and manage room allocations
            </p>
          </div>
        </div>

        {/* TOOLBAR */}
        <div className="bookings-toolbar form-actions">
          <div className="bookings-toolbar__filters">
            <label className="history-search">
              <i className="bi bi-search" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search room allocations"
                placeholder="Search by room, purpose, description..."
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
          </div>

          <div className="bookings-toolbar__actions">
            {selectedAllocationIds.length > 0 && (
              <FlexibleButton
                permission="room-allocations.create"
                className="btn btn-danger"
                onClick={() => setIsBulkDeleteOpen(true)}
                disabled={saving || loading}
              >
                <i className="bi bi-trash" aria-hidden="true" />
                Delete Selected ({selectedAllocationIds.length})
              </FlexibleButton>
            )}
            <FlexibleButton
              permission="room-allocations.create"
              className="btn btn-primary"
              onClick={() => setIsAddModalOpen(true)}
              disabled={saving}
            >
              <i className="bi bi-plus-lg" aria-hidden="true" />
              Create New Allocation
            </FlexibleButton>

            <FlexibleButton
              permission="room-allocations.create"
              className="btn btn-neutral"
              onClick={() => setIsImportModalOpen(true)}
              disabled={saving}
            >
              <i className="bi bi-file-earmark-excel" aria-hidden="true" />
              Bulk Import
            </FlexibleButton>
          </div>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            {error}
          </div>
        )}

        {/* TABLE CARD */}
        <section className="table-card content">
          <div className="office-table-wrapper">
            <table className="office-table">
              <thead>
                <tr>
                  {canManage && (
                    <th className="table-col-check">
                      <input
                        type="checkbox"
                        className="table-checkbox"
                        aria-label="Select all room allocations on this page"
                        checked={allVisibleAllocationsSelected}
                        disabled={loading || saving || sortedAllocations.length === 0}
                        onChange={toggleAllVisibleAllocations}
                        ref={(element) => {
                          if (element) element.indeterminate = someVisibleAllocationsSelected;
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
                      Room Name
                      <i className="bi bi-sort-alpha-down" />
                    </button>
                  </th>

                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("purpose")}
                    >
                      Purpose
                      <i className="bi bi-sort-alpha-down" />
                    </button>
                  </th>

                  <th>Description</th>
                  <th>Notes</th>
                  <th>Action</th>
                </tr>
              </thead>

              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={canManage ? 7 : 6} className="muted">
                      Loading room allocations...
                    </td>
                  </tr>
                ) : sortedAllocations.length === 0 ? (
                  <tr>
                    <td colSpan={canManage ? 7 : 6} className="muted">
                      No room allocation found.
                    </td>
                  </tr>
                ) : (
                  sortedAllocations.map((allocation, index) => (
                    <tr key={allocation.id}>
                      {canManage && (
                        <td className="table-col-check">
                          <input
                            type="checkbox"
                            className="table-checkbox"
                            aria-label={`Select allocation for room ${allocation.room?.name || ""}`}
                            checked={selectedAllocationIdSet.has(allocation.id)}
                            disabled={saving || loading}
                            onChange={() => toggleAllocationSelection(allocation.id)}
                          />
                        </td>
                      )}
                      <td className="table-col-no">{startRow + index}</td>

                      <td>
                        <strong>{allocation.room?.name || "-"}</strong>
                      </td>

                      <td>{allocation.purpose || "-"}</td>

                      <td>{allocation.description || "-"}</td>

                      <td>{allocation.notes || "-"}</td>

                      <td>
                        {canManage ? (
                          <TableRowActions
                            label="allocation"
                            rowLabel={allocation.room?.name}
                            onEdit={() => setEditingRow(allocation)}
                            onDelete={() => setDeletingRow(allocation)}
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
          </div>

          {/* PAGINATION */}
          <div className="office-pagination">
            <span className="office-page-info">
              Showing {startRow}–{endRow} of {pagination.total} room
              allocations
            </span>

            <div className="office-page-nav">
              <PageSizeSelect
                value={pageSize}
                onChange={(size) => {
                  setPageSize(size);
                  setSelectedAllocationIds([]);
                  setCurrentPage(1);
                }}
              />

              <button
                type="button"
                className="btn btn-neutral"
                disabled={loading || currentPage <= 1}
                onClick={() => {
                  setSelectedAllocationIds([]);
                  setCurrentPage((page) => Math.max(1, page - 1));
                }}
              >
                <i className="bi bi-chevron-left" aria-hidden="true" />
                Prev
              </button>

              <span className="office-page-info">
                Page {pagination.page} of {pagination.totalPages}
              </span>

              <button
                type="button"
                className="btn btn-neutral"
                disabled={
                  loading || currentPage >= pagination.totalPages
                }
                onClick={() => {
                  setSelectedAllocationIds([]);
                  setCurrentPage((page) =>
                    Math.min(pagination.totalPages, page + 1)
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
          schema={allocationSchema}
          onClose={() => setIsAddModalOpen(false)}
          onSubmit={handleAddAllocation}
        />
      )}

      {isImportModalOpen && (
        <ImportModal
          title="Bulk Import Room Allocations"
          templatePath="/excel/room_allocation_template.xlsx"
          templateHint="Download the template, add your room allocations, then upload the completed .xlsx file."
          requiredFields={[
            "Site",
            "Location",
            "Floor",
            "Room Name",
            "Allocation Purpose",
          ]}
          optionalFields={["Allocation Description", "Notes"]}
          endpoint="/api/room-allocation/import"
          entityLabel="Allocations"
          successMessage={(result) =>
            `${result.importedAllocations ?? 0} allocation(s) imported successfully.`
          }
          onClose={() => setIsImportModalOpen(false)}
          onImported={handleAllocationsImported}
        />
      )}

      {editingRow && (
        <AddModal
          schema={allocationSchema}
          mode="edit"
          initialValues={editingRow}
          onClose={() => setEditingRow(null)}
          onSubmit={handleEditAllocation}
        />
      )}

      {deletingRow && (
        <ConfirmModal
          title="Delete Allocation"
          message={`Delete the allocation for room ${deletingRow.room?.name || ""}? This cannot be undone.`}
          confirmLabel={saving ? "Deleting..." : "Delete"}
          danger
          onClose={() => !saving && setDeletingRow(null)}
          onConfirm={handleDeleteAllocation}
        />
      )}

      {isBulkDeleteOpen && (
        <ConfirmModal
          title="Delete selected allocations"
          message={`Permanently delete ${selectedAllocationIds.length} selected room allocations? This cannot be undone.`}
          confirmLabel={saving ? "Deleting..." : "Delete Allocations"}
          danger
          onClose={() => !saving && setIsBulkDeleteOpen(false)}
          onConfirm={handleBulkDeleteAllocations}
        />
      )}
    </MainLayout>
  );
}
