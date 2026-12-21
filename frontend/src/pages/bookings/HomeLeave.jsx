import { useCallback, useEffect, useMemo, useState } from "react";
import MainLayout from "../../components/MainLayout";
import apiRequest from "../../api/client";
import ExportModal from "../../components/modals/ExportModal";
import FlexibleButton from "../../components/FlexibleButtons";
import PageSizeSelect from "../../components/PageSizeSelect";
import TableRowActions from "../../components/TableRowActions";
import ConfirmModal from "../../components/modals/ConfirmModal";
import useAuth from "../../contexts/useAuth";

const PAGE_SIZE = 10;

const STATUS_OPTIONS = [
  { value: "", label: "All" },
  { value: "UPCOMING", label: "Upcoming" },
  { value: "ACTIVE", label: "Active" },
  { value: "RETURNED", label: "Returned" },
  { value: "CANCELLED", label: "Cancelled" },
];

const formatDate = (value) =>
  value ? String(value).slice(0, 10) : "-";

const formatStatus = (status) =>
  status === "UPCOMING" ? "Upcoming" : status === "ACTIVE" ? "Active" : status === "RETURNED" ? "Returned" : status === "CANCELLED" ? "Cancelled" : "-";

const statusClass = (status) =>
  status === "UPCOMING" ? "booked" : status === "ACTIVE" ? "in_house" : "checked_out";

export default function HomeLeave() {
  const { hasPermission } = useAuth();
  const canDeleteHomeLeaves = hasPermission("home.leaves");
  const [homeLeaves, setHomeLeaves] = useState([]);
  const [pagination, setPagination] = useState({ total: 0, totalPages: 1 });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [startedAtFrom, setStartedAtFrom] = useState("");
  const [startedAtTo, setStartedAtTo] = useState("");
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [selectedHomeLeaveIds, setSelectedHomeLeaveIds] = useState([]);
  const [isSelectingAll, setIsSelectingAll] = useState(false);
  const [deletingHomeLeave, setDeletingHomeLeave] = useState(null);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");

  const [sortConfig, setSortConfig] = useState({
    key: null,
    direction: "asc",
  });

  const loadHomeLeaves = useCallback(async () => {
    setIsLoading(true);
    setError("");

    try {
      const params = new URLSearchParams({
        page: String(currentPage),
        limit: String(pageSize),
      });

      if (search.trim()) params.set("search", search.trim());
      if (statusFilter) params.set("status", statusFilter);
      if (startedAtFrom) params.set("startedAtFrom", startedAtFrom);
      if (startedAtTo) params.set("startedAtTo", startedAtTo);

      const response = await apiRequest(`/api/booking/home-leaves?${params.toString()}`);
      const total = Number(response?.pagination?.total ?? 0);
      const totalPages = Math.max(
        1,
        Number(response?.pagination?.totalPages ?? Math.ceil(total / pageSize)),
      );

      setHomeLeaves(Array.isArray(response?.data) ? response.data : []);
      setSelectedHomeLeaveIds([]);
      setPagination({ total, totalPages });

      if (currentPage > totalPages) setCurrentPage(totalPages);
    } catch (err) {
      setError(err.message || "Failed to load home leaves.");
      setHomeLeaves([]);
      setSelectedHomeLeaveIds([]);
      setPagination({ total: 0, totalPages: 1 });
    } finally {
      setIsLoading(false);
    }
  }, [currentPage, pageSize, search, statusFilter, startedAtFrom, startedAtTo]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadHomeLeaves();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadHomeLeaves]);

  const selectedHomeLeaveIdSet = useMemo(() => new Set(selectedHomeLeaveIds), [selectedHomeLeaveIds]);

  const toggleHomeLeaveSelection = (id) => {
    setSelectedHomeLeaveIds((previous) => previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]);
  };

  const toggleAllHomeLeaves = async () => {
    if (allHomeLeavesSelected) {
      setSelectedHomeLeaveIds([]);
      return;
    }

    setIsSelectingAll(true);
    setError("");

    try {
      const params = new URLSearchParams({ idsOnly: "true" });

      if (search.trim()) params.set("search", search.trim());
      if (statusFilter) params.set("status", statusFilter);
      if (startedAtFrom) params.set("startedAtFrom", startedAtFrom);
      if (startedAtTo) params.set("startedAtTo", startedAtTo);

      const response = await apiRequest(`/api/booking/home-leaves?${params.toString()}`);

      setSelectedHomeLeaveIds(Array.isArray(response?.ids) ? response.ids : []);
    } catch (err) {
      setError(err.message || "Failed to select all home leaves.");
    } finally {
      setIsSelectingAll(false);
    }
  };

  const deleteHomeLeave = async (ids, isBulk = false) => {
    setActionError("");
    try {
      await apiRequest(isBulk ? "/api/booking/home-leaves" : `/api/booking/home-leaves/${ids[0]}`, {
        method: "DELETE",
        ...(isBulk ? { body: JSON.stringify({ ids }) } : {}),
      });
      setDeletingHomeLeave(null);
      setIsBulkDeleteOpen(false);
      setSelectedHomeLeaveIds([]);
      setActionSuccess(`${ids.length} home leave${ids.length === 1 ? "" : "s"} deleted.`);
      if (isBulk && currentPage > 1) {
        setCurrentPage(1);
      } else {
        await loadHomeLeaves();
      }
    } catch (err) {
      setActionError(err.message || "Failed to delete home leaves.");
    } 
  };

  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction: prev.key === key && prev.direction === "asc" ? "desc" : "asc",
    }));

    setCurrentPage(1);
  };

  const handleSearchChange = (value) => {
    setSearch(value);
    setCurrentPage(1);
  };

  const handleStatusChange = (value) => {
    setStatusFilter(value);
    setCurrentPage(1);
  };

  const handleDateChange = (setter, value) => {
    setter(value);
    setCurrentPage(1);
  };

  const { key: sortKey, direction: sortDirection } = sortConfig;
  const sortedHomeLeaves = (() => {
    if (!sortKey) return homeLeaves;

    return [...homeLeaves].sort((a, b) => {
      let aValue;
      let bValue;

      switch (sortKey) {
        case "booking_id":
          aValue = a.booking?.bookingNumber;
          bValue = b.booking?.bookingNumber;
          break;

        case "name":
          aValue = a.booking?.resident?.fullName;
          bValue = b.booking?.resident?.fullName;
          break;

        case "room":
          aValue = a.booking?.bed?.room?.name;
          bValue = b.booking?.bed?.room?.name;
          break;

        case "started_at":
          aValue = a.startedAt;
          bValue = b.startedAt;
          break;

        case "returned_at":
          aValue = a.returnedAt;
          bValue = b.returnedAt;
          break;

        case "reason":
          aValue = a.reason;
          bValue = b.reason;
          break;

        case "status":
          aValue = a.status;
          bValue = b.status;
          break;

        default:
          return 0;
      }

      aValue = (aValue ?? "").toString().toLowerCase();
      bValue = (bValue ?? "").toString().toLowerCase();

      if (aValue < bValue) {
        return sortDirection === "asc" ? -1 : 1;
      }

      if (aValue > bValue) {
        return sortDirection === "asc" ? 1 : -1;
      }

      return 0;
    });
  })();

  const allHomeLeavesSelected = pagination.total > 0 && selectedHomeLeaveIds.length === pagination.total;
  const someHomeLeavesSelected = selectedHomeLeaveIds.length > 0 && !allHomeLeavesSelected;

  const safePage = Math.min(currentPage, pagination.totalPages);

  const startRow =
    pagination.total === 0 ? 0 : (safePage - 1) * pageSize + 1;

  const endRow = Math.min(safePage * pageSize, pagination.total);

  return (
    <MainLayout>
      <div className="dashboard">
        {/* HEADER */}
        <div className="dashboard-header">
          <div className="dashboard-header__text">
            <h1 className="dashboard-header__title">Home Leaves</h1>

            <p className="dashboard-header__subtitle">
              Current and past home leaves
            </p>
          </div>
        </div>

        {/* TOOLBAR */}
        <div className="bookings-toolbar form-actions">
          <label className="history-search">
            <i className="bi bi-search" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search home leaves"
              placeholder="Search by booking ID, name, room, reason..."
              value={search}
              onChange={(event) => handleSearchChange(event.target.value)}
            />
          </label>

          <div className="bookings-toolbar__actions">
            {canDeleteHomeLeaves && selectedHomeLeaveIds.length > 0 && (
              <FlexibleButton className="btn btn-danger" onClick={() => setIsBulkDeleteOpen(true)}>
                <i className="bi bi-trash" aria-hidden="true" />
                Delete Selected ({selectedHomeLeaveIds.length})
              </FlexibleButton>
            )}
            <label className="calendar-date-filter">
              <span>Leave From</span>
              <input
                type="date"
                aria-label="Filter home leaves from date"
                value={startedAtFrom}
                onChange={(event) => handleDateChange(setStartedAtFrom, event.target.value)}
              />
            </label>
            <label className="calendar-date-filter">
              <span>Leave To</span>
              <input
                type="date"
                aria-label="Filter home leaves through date"
                value={startedAtTo}
                onChange={(event) => handleDateChange(setStartedAtTo, event.target.value)}
              />
            </label>
            <label className="calendar-date-filter">
              <span>Status</span>
              <select
                aria-label="Filter home leaves by status"
                value={statusFilter}
                onChange={(event) => handleStatusChange(event.target.value)}
              >
                {STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <FlexibleButton
              permission="home.leaves"
              className="btn btn-neutral"
              onClick={() => setIsExportModalOpen(true)}
            >
              <i className="bi bi-file-earmark-excel" aria-hidden="true" />
              Export
            </FlexibleButton>
          </div>
        </div>

        {/* TABLE CARD */}
        <section className="table-card content">
          {actionSuccess && <div className="frontdesk-overdue-alert" role="status">{actionSuccess}</div>}
          {actionError && <div className="frontdesk-overdue-alert" role="alert">{actionError}</div>}
          <div className="office-table-wrapper">
            <table className="office-table">
              <thead>
                <tr>
                  {canDeleteHomeLeaves && <th className="table-col-check"><input type="checkbox" className="table-checkbox" aria-label="Select all home leaves" checked={allHomeLeavesSelected} disabled={isLoading || pagination.total === 0 || isSelectingAll} onChange={toggleAllHomeLeaves} ref={(element) => { if (element) element.indeterminate = someHomeLeavesSelected; }} /></th>}
                  <th className="table-col-no">No</th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("booking_id")}
                    >
                      Booking ID
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("name")}
                    >
                      Name
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("room")}
                    >
                      Room
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("started_at")}
                    >
                      Leave Started
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("returned_at")}
                    >
                      Returned At
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("reason")}
                    >
                      Reason
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("status")}
                    >
                      Status
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  {canDeleteHomeLeaves && <th>Action</th>}
                </tr>
              </thead>

              <tbody>
                {error ? (
                  <tr>
                    <td colSpan={canDeleteHomeLeaves ? 10 : 8} className="muted">
                      {error}
                    </td>
                  </tr>
                ) : isLoading ? (
                  <tr>
                    <td colSpan={canDeleteHomeLeaves ? 10 : 8} className="muted">
                      Loading home leaves...
                    </td>
                  </tr>
                ) : sortedHomeLeaves.length === 0 ? (
                  <tr>
                    <td colSpan={canDeleteHomeLeaves ? 10 : 8} className="muted">
                      No home leaves found.
                    </td>
                  </tr>
                ) : (
                  sortedHomeLeaves.map((homeLeave, index) => (
                    <tr key={homeLeave.id}>
                      {canDeleteHomeLeaves && <td className="table-col-check"><input type="checkbox" className="table-checkbox" aria-label={`Select home leave for ${homeLeave.booking?.resident?.fullName || homeLeave.booking?.bookingNumber || "resident"}`} checked={selectedHomeLeaveIdSet.has(homeLeave.id)} onChange={() => toggleHomeLeaveSelection(homeLeave.id)} /></td>}
                      <td className="table-col-no">
                        {(safePage - 1) * pageSize + index + 1}
                      </td>

                      <td>
                        <strong>
                          {homeLeave.booking?.bookingNumber || "-"}
                        </strong>
                      </td>
                      <td>{homeLeave.booking?.resident?.fullName || "-"}</td>

                      <td>{homeLeave.booking?.bed?.room?.name || "-"}</td>

                      <td>{formatDate(homeLeave.startedAt)}</td>

                      <td>{formatDate(homeLeave.returnedAt)}</td>

                      <td>{homeLeave.reason || "-"}</td>

                      <td>
                        <span
                          className={`booking-status booking-status--${statusClass(homeLeave.status)}`}
                        >
                          {formatStatus(homeLeave.status)}
                        </span>
                      </td>
                      {canDeleteHomeLeaves && <td><TableRowActions label="home leave" rowLabel={homeLeave.booking?.resident?.fullName} onDelete={() => setDeletingHomeLeave(homeLeave)} permission="home.leaves" /></td>}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}
          <div className="office-pagination">
            <span className="office-page-info">
              Showing {startRow}–{endRow} of {pagination.total} home leaves
            </span>

            <div className="office-page-nav">
              <PageSizeSelect
                value={pageSize}
                onChange={(size) => {
                  setPageSize(size);
                  setCurrentPage(1);
                }}
              />

              <button
                type="button"
                className="btn btn-neutral"
                disabled={isLoading || safePage <= 1}
                onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
              >
                <i className="bi bi-chevron-left" aria-hidden="true" />
                Prev
              </button>

              <span className="office-page-info">
                Page {safePage} of {pagination.totalPages}
              </span>

              <button
                type="button"
                className="btn btn-neutral"
                disabled={isLoading || safePage >= pagination.totalPages}
                onClick={() =>
                  setCurrentPage((prev) =>
                    Math.min(pagination.totalPages, prev + 1),
                  )
                }
              >
                Next
                <i className="bi bi-chevron-right" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </div>
      {deletingHomeLeave && <ConfirmModal title="Delete home leave" message={`Permanently delete the home leave for ${deletingHomeLeave.booking?.resident?.fullName || "this resident"}? This cannot be undone.`} confirmLabel="Delete" danger onClose={() => setDeletingHomeLeave(null)} onConfirm={() => deleteHomeLeave([deletingHomeLeave.id])} />}
      {isBulkDeleteOpen && <ConfirmModal title="Delete selected home leaves" message={`Permanently delete ${selectedHomeLeaveIds.length} selected home leaves? This cannot be undone.`} confirmLabel="Delete" danger onClose={() => setIsBulkDeleteOpen(false)} onConfirm={() => deleteHomeLeave(selectedHomeLeaveIds, true)} />}
      {isExportModalOpen && (
        <ExportModal
          title="Export Home Leaves"
          endpoint="/api/booking/home-leaves/export"
          filename="home-leaves.xlsx"
          entityLabel="home leaves"
          filterFields={[
            { name: "search", label: "Search", placeholder: "Booking ID, name, room, reason..." },
            { name: "startedAtFrom", label: "Leave From", type: "date" },
            { name: "startedAtTo", label: "Leave To", type: "date" },
            { name: "status", label: "Status", type: "select", placeholderOption: "All statuses", options: STATUS_OPTIONS.filter((option) => option.value) },
          ]}
          initialFilters={{ search, startedAtFrom, startedAtTo, status: statusFilter }}
          onClose={() => setIsExportModalOpen(false)}
        />
      )}
    </MainLayout>
  );
}
