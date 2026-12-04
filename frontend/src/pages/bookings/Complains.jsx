import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import MainLayout from "../../components/MainLayout";
import { fetchComplaints } from "../../api/complaints";
import { fetchNotifications } from "../../api/notifications";
import PageSizeSelect from "../../components/PageSizeSelect";
import ExportModal from "../../components/modals/ExportModal";

const PAGE_SIZE = 10;

const STATUS_TABS = [
  { key: "OPEN", label: "Open" },
  { key: "IN_PROGRESS", label: "In Progress" },
  { key: "RESOLVED", label: "Resolved" },
  { key: "CLOSED", label: "Closed" },
  { key: "REJECTED", label: "Rejected" },
];

const STATUS_OPTIONS = STATUS_TABS.map((tab) => tab.key);

const PRIORITY_OPTIONS = ["LOW", "MEDIUM", "HIGH", "URGENT"];

const formatStatus = (status) => status.replaceAll("_", " ");

export default function Complains() {
  const navigate = useNavigate();

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState("OPEN");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [complaints, setComplaints] = useState([]);
  const [unreadComplaintIds, setUnreadComplaintIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  useEffect(() => {
    let active = true;
    fetchNotifications()
      .then((result) => {
        if (!active) return;
        setUnreadComplaintIds(result?.unreadComplaintIds ?? []);
      })
      .catch((requestError) => {
        console.error("Failed to load complaint notifications:", requestError);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      fetchComplaints({
        page: "1",
        limit: "100",
        ...(priorityFilter ? { priority: priorityFilter } : {}),
      })
        .then((result) => {
          if (active) setComplaints(result?.data ?? []);
        })
        .catch((requestError) => {
          if (!active) return;
          setComplaints([]);
          setError(requestError?.message || "Failed to load complaints.");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [priorityFilter]);

  const [sortConfig, setSortConfig] = useState({
    key: null,
    direction: "asc",
  });

  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction:
        prev.key === key && prev.direction === "asc"
          ? "desc"
          : "asc",
    }));

    setCurrentPage(1);
  };

  const selectTab = (tab) => {
    setActiveTab(tab);
    setCurrentPage(1);
  };

  /*
   * TAB COUNTS
   */
  const statusCounts = useMemo(() => {
    const counts = {};

    for (const status of STATUS_OPTIONS) {
      counts[status] = 0;
    }

    for (const complain of complaints) {
      if (counts[complain.status] !== undefined) {
        counts[complain.status] += 1;
      }
    }

    return counts;
  }, [complaints]);

  /*
   * SEARCH
   */
  const filteredComplains = useMemo(() => {
    const query = search.trim().toLowerCase();

    return complaints.filter((complain) => {
      if (complain.status !== activeTab) return false;

      if (!query) return true;

      return [
        complain.id,
        complain.booking?.bookingNumber,
        complain.booking?.bed?.room?.name,
        complain.booking?.resident?.fullName,
        complain.category,
        complain.priority,
        complain.createdAt,
      ].some((value) =>
        (value || "").toString().toLowerCase().includes(query)
      );
    });
  }, [complaints, search, activeTab]);

  /*
   * SORT
   */
  const sortedComplains = useMemo(() => {
    if (!sortConfig.key) return filteredComplains;

    return [...filteredComplains].sort((a, b) => {
      let aValue;
      let bValue;

      switch (sortConfig.key) {
        case "complain_id":
          aValue = a.booking?.bookingNumber;
          bValue = b.booking?.bookingNumber;
          break;

        case "room":
          aValue = a.booking?.bed?.room?.name;
          bValue = b.booking?.bed?.room?.name;
          break;

        case "name":
          aValue = a.booking?.resident?.fullName;
          bValue = b.booking?.resident?.fullName;
          break;

        case "type":
          aValue = a.category;
          bValue = b.category;
          break;

        case "priority":
          aValue = a.priority;
          bValue = b.priority;
          break;

        case "assigned_to":
          aValue = a.assignedTo?.name;
          bValue = b.assignedTo?.name;
          break;

        case "submitted_date":
          aValue = a.createdAt;
          bValue = b.createdAt;
          break;

        case "resolved_at":
          aValue = a.resolvedAt;
          bValue = b.resolvedAt;
          break;

        case "details":
          aValue = a.description;
          bValue = b.description;
          break;

        default:
          return 0;
      }

      aValue = (aValue ?? "").toString().toLowerCase();
      bValue = (bValue ?? "").toString().toLowerCase();

      if (aValue < bValue) {
        return sortConfig.direction === "asc" ? -1 : 1;
      }

      if (aValue > bValue) {
        return sortConfig.direction === "asc" ? 1 : -1;
      }

      return 0;
    });
  }, [filteredComplains, sortConfig]);

  /*
   * PAGINATION
   */
  const totalPages = Math.max(
    1,
    Math.ceil(sortedComplains.length / pageSize)
  );

  const safePage = Math.min(currentPage, totalPages);

  const pagedComplains = useMemo(() => {
    const startIndex = (safePage - 1) * pageSize;

    return sortedComplains.slice(
      startIndex,
      startIndex + pageSize
    );
  }, [sortedComplains, pageSize, safePage]);

  const startRow =
    filteredComplains.length === 0
      ? 0
      : (safePage - 1) * pageSize + 1;

  const endRow = Math.min(
    safePage * pageSize,
    filteredComplains.length
  );

  const handleSearchChange = (value) => {
    setSearch(value);
    setCurrentPage(1);
  };

  const handlePriorityFilterChange = (value) => {
    setPriorityFilter(value);
    setCurrentPage(1);
  };

  /*
   * VIEW COMPLAINT
   */
  const handleViewComplaint = (complainId) => {
    navigate(`/bookings/complains/${complainId}`);
  };

  const formatDate = (value) => value
    ? new Date(value).toLocaleDateString("en-GB")
    : "-";

  const showAssignedTo = ["IN_PROGRESS", "RESOLVED"].includes(activeTab);
  const showResolvedAt = ["RESOLVED", "CLOSED"].includes(activeTab);
  const showResolution = activeTab === "RESOLVED";

  const columnCount =
    7 +
    (showAssignedTo ? 1 : 0) +
    (showResolvedAt ? 1 : 0) +
    (showResolution ? 1 : 0);

  return (
    <MainLayout>
      <div className="dashboard">

        {/* HEADER */}
        <div className="dashboard-header">
          <div className="dashboard-header__text">
            <h1 className="dashboard-header__title">
              Complaints
            </h1>

            <p className="dashboard-header__subtitle">
              View and manage guest complaints
            </p>
          </div>
        </div>

        {/* TOOLBAR */}
        <div className="bookings-toolbar form-actions">
          <label className="history-search">
            <i
              className="bi bi-search"
              aria-hidden="true"
            />

            <input
              type="search"
              aria-label="Search complaints"
              placeholder="Search by complaint ID, room, name, type..."
              value={search}
              onChange={(event) =>
                handleSearchChange(event.target.value)
              }
            />
          </label>

          <div className="bookings-toolbar__actions">
            <label className="calendar-date-filter">
              <span>Priority</span>

              <select
                aria-label="Filter complaints by priority"
                value={priorityFilter}
                onChange={(event) =>
                  handlePriorityFilterChange(event.target.value)
                }
              >
                <option value="">All</option>

                {PRIORITY_OPTIONS.map((priority) => (
                  <option key={priority} value={priority}>
                    {priority}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              className="btn btn-neutral"
              onClick={() => setIsExportModalOpen(true)}
            >
              <i className="bi bi-file-earmark-excel" aria-hidden="true" />
              Export Excel
            </button>
          </div>
        </div>

        {/* TABLE CARD */}
        <section className="table-card content">
          <div className="detail-card__head detail-card__head--tabs">
            <div
              className="detail-tabs"
              role="tablist"
              aria-label="Complaint status tabs"
            >
              {STATUS_TABS.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.key}
                  className={`detail-tab ${
                    activeTab === tab.key ? "is-active" : ""
                  }`}
                  onClick={() => selectTab(tab.key)}
                >
                  {tab.label}

                  <span className="detail-tab__count">
                    {statusCounts[tab.key] ?? 0}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="office-table-wrapper">
            <table className="office-table">

              <thead>
                <tr>
                  <th className="table-col-no">
                    No
                  </th>

                  {/* COMPLAINT ID */}
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() =>
                        handleSort("complain_id")
                      }
                    >
                      Booking ID

                      <i
                        className="bi bi-sort-alpha-down"
                        aria-hidden="true"
                      />
                    </button>
                  </th>

                  {/* ROOM */}
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() =>
                        handleSort("room")
                      }
                    >
                      Room

                      <i
                        className="bi bi-sort-alpha-down"
                        aria-hidden="true"
                      />
                    </button>
                  </th>

                  {/* NAME */}
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() =>
                        handleSort("name")
                      }
                    >
                      Name

                      <i
                        className="bi bi-sort-alpha-down"
                        aria-hidden="true"
                      />
                    </button>
                  </th>

                  {/* TYPE */}
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() =>
                        handleSort("type")
                      }
                    >
                      Type

                      <i
                        className="bi bi-sort-alpha-down"
                        aria-hidden="true"
                      />
                    </button>
                  </th>

                  {/* PRIORITY */}
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() =>
                        handleSort("priority")
                      }
                    >
                      Priority

                      <i
                        className="bi bi-sort-alpha-down"
                        aria-hidden="true"
                      />
                    </button>
                  </th>

                  {/* ASSIGNED TO */}
                  

                  {/* SUBMITTED DATE */}
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() =>
                        handleSort("submitted_date")
                      }
                    >
                      Submitted Date

                      <i
                        className="bi bi-sort-alpha-down"
                        aria-hidden="true"
                      />
                    </button>
                  </th>

                  {/* RESOLVED DATE */}
                  {showResolvedAt && (
                    <th>
                      <button
                        type="button"
                        className="table-sort"
                        onClick={() =>
                          handleSort("resolved_at")
                        }
                      >
                        Resolved

                        <i
                          className="bi bi-sort-alpha-down"
                          aria-hidden="true"
                        />
                      </button>
                    </th>
                  )}

                  {/* RESOLUTION */}
                  {showResolution && (
                    <th>Resolution</th>
                  )}

                  <th>
                    Action
                  </th>
                </tr>
              </thead>

              <tbody>
                {loading ? (
                  <tr><td colSpan={columnCount} className="muted">Loading complaints...</td></tr>
                ) : error ? (
                  <tr><td colSpan={columnCount} role="alert">{error}</td></tr>
                ) : pagedComplains.length === 0 ? (
                  <tr>
                    <td
                      colSpan={columnCount}
                      className="muted"
                    >
                      No complaints found.
                    </td>
                  </tr>
                ) : (
                  pagedComplains.map(
                    (complain, index) => (
                      <tr
                      key={complain.id}
                      >
                        {/* NO */}
                        <td className="table-col-no">
                          {(safePage - 1) *
                            pageSize +
                            index +
                            1}
                        </td>

                        {/* COMPLAINT ID */}
                        <td>
                          <strong>
                            {complain.booking?.bookingNumber || "-"}
                          </strong>
                        </td>

                        {/* ROOM */}
                        <td>
                          {complain.booking?.bed?.room?.name || "-"}
                        </td>

                        {/* NAME */}
                        <td>
                          {complain.booking?.resident?.fullName || "-"}
                        </td>

                        {/* TYPE */}
                        <td>
                          {complain.category || "-"}
                        </td>

                        {/* PRIORITY */}
                        <td>
                          <span
                            className={`complain-priority complain-priority--${(
                              complain.priority || "medium"
                            ).toLowerCase()}`}
                          >
                            {complain.priority || "-"}
                          </span>
                        </td>

                        {/* ASSIGNED TO */}
                       

                        {/* SUBMITTED DATE */}
                        <td>
                          {formatDate(complain.createdAt)}
                        </td>

                        {/* RESOLVED DATE */}
                        {showResolvedAt && (
                          <td>
                            {formatDate(complain.resolvedAt)}
                          </td>
                        )}

                        {/* RESOLUTION */}
                        {showResolution && (
                          <td className="table-cell-truncate">
                            <span title={complain.resolution || "-"}>
                              {complain.resolution || "-"}
                            </span>
                          </td>
                        )}

                        {/* ACTION */}
                        <td>
                          <div className="table-actions">
                            <button
                              type="button"
                              className="btn btn-neutral"
                              title={`View complaint ${complain.id}`}
                              onClick={() =>
                                handleViewComplaint(
                                  complain.id
                                )
                              }
                            >
                              <i
                                className="bi bi-eye"
                                aria-hidden="true"
                              />
                              {unreadComplaintIds.includes(complain.id) && (
                                <span className="side-nav-alert-dot" aria-label="Unread complaint activity" />
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  )
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}
          <div className="office-pagination">
            <span className="office-page-info">
              Showing {startRow}–{endRow} of{" "}
              {filteredComplains.length} complaints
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
                disabled={safePage <= 1}
                onClick={() =>
                  setCurrentPage((prev) =>
                    Math.max(1, prev - 1)
                  )
                }
              >
                <i
                  className="bi bi-chevron-left"
                  aria-hidden="true"
                />

                Prev
              </button>

              <span className="office-page-info">
                Page {safePage} of {totalPages}
              </span>

              <button
                type="button"
                className="btn btn-neutral"
                disabled={safePage >= totalPages}
                onClick={() =>
                  setCurrentPage((prev) =>
                    Math.min(
                      totalPages,
                      prev + 1
                    )
                  )
                }
              >
                Next

                <i
                  className="bi bi-chevron-right"
                  aria-hidden="true"
                />
              </button>

            </div>
          </div>
        </section>
      </div>

      {isExportModalOpen && (
        <ExportModal
          title="Export Complaints"
          endpoint="/api/complaint/export"
          filename="complaints.xlsx"
          entityLabel="complaints"
          initialFilters={{
            search,
            status: activeTab,
            priority: priorityFilter,
          }}
          filterFields={[
            {
              name: "search",
              label: "Search",
              placeholder: "Booking ID, resident name, or type",
            },
            {
              name: "status",
              label: "Status",
              type: "checkboxes",
              options: STATUS_OPTIONS.map((status) => ({
                value: status,
                label: formatStatus(status),
              })),
            },
            {
              name: "priority",
              label: "Priority",
              type: "select",
              placeholderOption: "Any priority",
              options: PRIORITY_OPTIONS.map((priority) => ({
                value: priority,
                label: priority,
              })),
            },
          ]}
          onClose={() => setIsExportModalOpen(false)}
        />
      )}
    </MainLayout>
  );
}
