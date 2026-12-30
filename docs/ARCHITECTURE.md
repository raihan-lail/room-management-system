# System Architecture

This document describes the deployed application structure and the data model defined in `backend-express/prisma/schema.prisma`. The backend is a Bun-hosted Express and TypeScript API, the frontend is a React application built with Vite, and PostgreSQL is accessed through Prisma 7.

## System context

```mermaid
flowchart LR
  Employee[Employee browser]
  Frontend[React + Vite frontend]
  API[Express API<br/>Bun + TypeScript]
  WS[WebSocket notification endpoint]
  DB[(PostgreSQL)]
  SMTP[SMTP mail provider]
  Proxy[Caddy reverse proxy]

  Employee -->|HTTPS| Proxy
  Proxy --> Frontend
  Frontend -->|HTTP JSON<br/>httpOnly cookie| API
  Frontend <-->|WebSocket<br/>single-use ticket| WS
  API -->|Prisma 7| DB
  WS --> API
  API -->|email delivery| SMTP
```

In the Compose deployment, Caddy is the public entry point; it serves the frontend and routes application traffic within the Docker network. The frontend sends API requests with browser credentials enabled. API CORS is configured from `CORS_ORIGINS`. The HTTP server also upgrades `/ws/notifications` requests to authenticated WebSocket connections.

## Application components

```mermaid
flowchart TB
  subgraph Client[Frontend: React + Vite]
    Pages[Employee pages]
    Auth[AuthProvider and protected routes]
    ApiClient[API client<br/>fetch + credentials include]
    Socket[Notification WebSocket client]
    Pages --> Auth
    Pages --> ApiClient
    Pages --> Socket
  end

  subgraph Server[Backend: Bun + Express + TypeScript]
    Entry[server.ts<br/>middleware, HTTP server, route mounting]
    Routes[Express route modules]
    Guards[Authentication and permission middleware]
    Controllers[Controllers]
    Services[Audit, notification, email, settings services]
    Ticket[Single-use socket tickets]
    Entry --> Routes
    Routes --> Guards
    Guards --> Controllers
    Controllers --> Services
    Entry --> Ticket
  end

  Prisma[Prisma 7 client]
  Database[(PostgreSQL)]
  Mail[SMTP]
  Client -->|JSON over HTTP| Entry
  Client <-->|WebSocket events| Entry
  Controllers --> Prisma
  Services --> Prisma
  Prisma --> Database
  Services --> Mail
```

The API mounts routers under `/api`: auth, employees, roles, sites, permissions, locations, rooms, beds, notifications, audit logs, room allocations, residents, bookings, booking approvals, dashboard, and email logs. Authentication and authorization middleware protect employee routes according to permissions. Residents are profile records rather than login accounts; public complaint and rating routes use booking feedback tokens.

## Use cases

The use cases below describe the domain supported by the application and data model. An employee's available actions depend on their assigned roles and permissions. Residents do not sign in; they can submit complaints or ratings from public booking links delivered by email when an email address is available.

```mermaid
flowchart LR
  Employee[Employee / front desk]
  Admin[Administrator]
  Resident[Resident]

  UCAuth([Sign in and manage account])
  UCInventory([Maintain sites and room inventory])
  UCAllocation([Allocate rooms])
  UCResident([Manage resident profiles])
  UCBooking([Create and manage bookings])
  UCCheck([Check in, home leave, return, and check out])
  UCNotify([Receive notifications and email updates])
  UCAudit([Review audit and email logs])
  UCAccess([Manage employees, roles, and permissions])
  UCComplaint([Submit and handle booking complaints])
  UCRating([Rate a completed stay])

  Employee --> UCAuth
  Employee --> UCInventory
  Employee --> UCAllocation
  Employee --> UCResident
  Employee --> UCBooking
  Employee --> UCCheck
  Employee --> UCNotify
  Employee --> UCAudit
  Admin --> UCAccess
  Admin --> UCInventory
  Admin --> UCAudit
  Resident --> UCComplaint
  Resident --> UCRating
  Employee --> UCComplaint
```

## Data flow diagrams

### Level 0: system context

```mermaid
flowchart LR
  Employee[Employee / administrator]
  Resident[Resident]
  RMS((Room Management System))
  Mail[SMTP provider]
  Store[(PostgreSQL)]

  Employee -->|Credentials, inventory and booking actions| RMS
  RMS -->|Pages' data, access results, notifications| Employee
  Resident -->|Submit complaint or rating with booking link| RMS
  RMS -->|Feedback link by email when address is available| Resident
  RMS -->|Email messages| Mail
  Mail -->|Delivery result| RMS
  RMS <-->|Accounts, permissions, inventory, bookings,<br/>events, notifications and logs| Store
```

### Level 1: request, persistence, and notification flow

```mermaid
flowchart TB
  Actor[Employee or feedback-link visitor]
  UI[React frontend]
  Auth[Authenticate employee or validate feedback token]
  Handler[Express route and controller]
  Domain[Validate and apply domain operation]
  DB[(PostgreSQL via Prisma)]
  Audit[(Audit log)]
  Notify[Create user notification]
  WS{Active WebSocket?}
  Browser[Connected user browser]
  Email[Send email when required]
  EmailLog[(Email log)]
  Response[HTTP JSON response]

  Actor -->|Input| UI
  UI -->|HTTP request| Auth
  Auth -->|Rejected| Response
  Auth -->|Allowed| Handler
  Handler --> Domain
  Domain <-->|Read/write domain records| DB
  Domain -->|Audited action| Audit
  Audit --> DB
  Domain -->|When action requires notification| Notify
  Notify --> DB
  Notify --> WS
  WS -->|Yes: push event| Browser
  WS -->|No: persisted for later retrieval| DB
  Domain -->|When action requires email| Email
  Email -->|Result| EmailLog
  EmailLog --> DB
  Domain --> Response
  Response --> UI
  UI -->|Rendered result| Actor
```

## Main business flows

### Room inventory setup

```mermaid
flowchart LR
  Site[Create or select site] --> Location[Create location]
  Location --> Floor[Add floor]
  Floor --> Room[Create room and set bookable status]
  Room --> Bed[Add beds and set bed status]
  Room --> Allocation{Room has a dedicated allocation?}
  Allocation -->|Yes| Purpose[Record allocation purpose and notes]
  Allocation -->|No| Ready[Room remains in general inventory]
  Bed --> Ready
  Purpose --> Ready
```

The hierarchy is persisted as `Site → Location → Floor → Room → Bed`. A room can have at most one `RoomAllocation`; bed status is represented by `VACANT`, `BOOKED`, `OCCUPIED`, or `HOME_LEAVE`.

### Booking and stay lifecycle

```mermaid
stateDiagram-v2
  [*] --> CONFIRMED: Manual booking created or future stay imported
  [*] --> IN_HOUSE: Current stay imported from Excel
  [*] --> CHECKED_OUT: Past stay imported from Excel
  CONFIRMED --> IN_HOUSE: Resident checks in
  IN_HOUSE --> HOME_LEAVE: Home leave starts
  HOME_LEAVE --> IN_HOUSE: Resident returns
  IN_HOUSE --> CHECKED_OUT: Resident checks out
  CONFIRMED --> CANCELLED: Booking cancelled
  CONFIRMED --> ARCHIVED: Booking archived / no-show handled
  CHECKED_OUT --> ARCHIVED: Record archived
  CANCELLED --> [*]
  ARCHIVED --> [*]
```

Each booking links a resident to a bed and stores the planned start/end dates, current status, and applicable lifecycle timestamps. Home leave is tracked in a separate `HomeLeave` record, while `BookingEvent` records actions and their actor. The bed's availability/status must remain consistent with the booking lifecycle; exact transitions are enforced by booking endpoints.

Manually created bookings always start as `CONFIRMED`, including bookings whose start date is today; frontdesk check-in moves them to `IN_HOUSE`. Excel imports alone infer status from the current UTC calendar date: future stays are `CONFIRMED`, stays whose date range includes today are `IN_HOUSE`, and past stays are `CHECKED_OUT`, except imported `CANCELLED` and `ARCHIVED` statuses, which are preserved. Imported current and completed stays receive `checkedInAt` set to the planned start date; completed stays also receive `checkedOutAt` set to the planned end date. Bed status is refreshed after creation.

A home leave can start immediately or on a future date. A future-dated leave has status `UPCOMING` and keeps the booking `IN_HOUSE`; the background processor changes it to `ACTIVE` on its UTC start date, moves an in-house booking to `HOME_LEAVE`, and refreshes the bed status. Leaves starting today are created as `ACTIVE` immediately. Checking out before an upcoming leave starts cancels that leave. The bed continues to be reported as `HOME_LEAVE` in date-filtered bed views even after the booking's planned end date, until the resident returns.

A resident cannot hold overlapping active bookings. Booking creation, updates, and extensions reject any date range that overlaps the resident's existing `CONFIRMED`, `IN_HOUSE`, or `HOME_LEAVE` bookings, preventing double-booking across beds. A bed whose status is `HOME_LEAVE` is held for the resident and cannot be booked for any dates, and it is excluded from vacant-bed selection and calendar moves, until the resident returns and the bed status changes.

Staff with `bookings.import` can import bookings for existing residents by email, or import bookings with new resident profiles. The add-resident template allows email to be blank and creates no login accounts; imported residents with an email can receive booking lifecycle messages and feedback links. Beds are matched by location, floor, room, and bed for existing residents, and by site, location, floor, room, and bed when adding residents. The optional status field accepts `CONFIRMED`, `IN_HOUSE`, `HOME_LEAVE`, `CHECKED_OUT`, `CANCELLED`, or `ARCHIVED`; date-based status inference applies except that `CANCELLED` and `ARCHIVED` are preserved. The optional `HomeLeave?` column accepts `YES`/`NO` (blank = `NO`); for `YES` rows the Excel `ended_at` value is treated as the home leave start date, while the booking's `endedAt` is set to one year after `started_at`. This creates an `ACTIVE` home leave with `startedAt` equal to that leave start date, sets the booking status to `HOME_LEAVE`, and writes a `home_leave_started` booking event, regardless of whether the dates are past, current, or future. Explicit `CANCELLED` and `ARCHIVED` statuses are still preserved over `HomeLeave?`. Both paths validate row data and bed access, record booking events, refresh bed statuses, and write an audit log and completion notification. Each batch is transactional, so a booking conflict prevents the batch from being committed.

Bookings can be permanently deleted individually or in bulk from the table view. Deletion removes the booking's dependent lifecycle records in one transaction, refreshes the affected bed statuses, and writes an audit log and notification.

Employees with the `resident.delete` permission can permanently delete resident profiles individually or in bulk. Deletion removes the resident, bookings, and booking dependents in one transaction, refreshes affected bed statuses, and writes an audit log and employee notification.

Booking edits, date extensions, cancellations, archiving, and calendar moves are recorded as `BookingChangeRequest` records. The booking stays unchanged while a request is pending. Staff with `bookings.approve` can approve or reject requests; approval revalidates resident and bed availability before applying edits and refreshing affected bed statuses. Check-in and check-out remain immediate lifecycle operations, while home leave starts immediately for today or earlier and is activated automatically on its scheduled start date when dated in the future. The calendar treats a booking's end date as its last booked day, so blocks and drag-selected ranges include that date. Once a resident checks out, the calendar releases the remaining planned days from the actual check-out date so they can be booked again. To keep rendering light, the calendar renders a single location and floor at a time, defaulting to the first location and its first floor; other combinations are reached through the Location and Floor filters. The calendar also lists beds belonging to allocated rooms as full-range `ALLOCATED` blocks labeled with the allocation purpose, and those beds cannot be booked.

The Front Desk views support a start-to-end date range filter. Arrival and departure use the booking start/end dates, near-end uses the booking end date, home leave uses the leave start date, and historical ranges use stay-overlap rules so records active during the range remain visible. On the current range, an in-house booking whose end date has passed remains in the departure tab and is highlighted as overdue so it can still be checked out. The selected range is applied consistently to tab counts and Excel exports; only the current range exposes row actions.

### Complaint and stay feedback

```mermaid
flowchart TD
  Stay[Booking / stay] --> CheckIn[Resident checked in]
  CheckIn --> Token[Create hashed complaint token and email link]
  Token --> Complaint{Complaint submitted from link?}
  Complaint -->|Yes| Open[Create complaint linked to booking]
  Open --> Assign[Optionally assign to employee]
  Assign --> Resolve[Record resolution and update status]
  Resolve --> Close[Close or reject complaint]
  Complaint -->|No or after stay| Complete[Stay completed]
  Close --> Complete
  Complete --> Rating{Rating submitted?}
  Rating -->|Yes| Save[Store one booking rating]
  Rating -->|No| End[Workflow ends]
  Save --> End
```

At check-in the system creates a random complaint token for the booking, stores only its SHA-256 hash in `FeedbackToken`, and includes a public link (`/booking/:bookingId/complaint/:token`) in the welcome email when the resident has an email address. The public feedback endpoints resolve the booking from the token hash, require the link to be unexpired, and only accept submissions while the booking is `IN_HOUSE` or `HOME_LEAVE`. Submitted complaints are recorded like any other complaint and appear in the staff complaint views at `/bookings/complains`. Staff can change a complaint's priority (`PATCH /api/complaint/:id/priority`) and status (`PATCH /api/complaint/:id/status`) from the complaint details page, and filter the complaints table by status and priority. The filtered set can be exported to Excel through `GET /api/complaint/export`.

At check-out the system creates a single-use rating token and includes a public link (`/booking/:bookingId/rating/:token`) in the goodbye email when the resident has an email address. Submitting a rating marks the token as used inside the same transaction that stores the rating, so the link cannot be reused; only `CHECKED_OUT` or `ARCHIVED` bookings can be rated. Ratings are exposed to staff through the mounted `/api/rating` routes and the `/bookings/rating` page.

## Request and data flows

### Authenticated API request

```mermaid
sequenceDiagram
  actor User
  participant UI as React page
  participant Client as API client
  participant API as Express route/controller
  participant Guard as Auth/permission middleware
  participant Prisma
  participant DB as PostgreSQL

  User->>UI: Perform an action or load data
  UI->>Client: Call API endpoint
  Client->>API: HTTP request with credentials
  API->>Guard: Validate session and access
  alt Session or permission is invalid
    Guard-->>Client: HTTP error response
    Client-->>UI: Reject with status and message
  else Request is allowed
    Guard->>API: Continue request
    API->>Prisma: Read or change records
    Prisma->>DB: Parameterized database operation
    DB-->>Prisma: Result
    Prisma-->>API: Typed records
    API-->>Client: JSON response
    Client-->>UI: Resolve response
  end
```

### Booking lifecycle and side effects

```mermaid
flowchart LR
  Staff[Authorized staff] --> BookingAPI[Booking API]
  BookingAPI --> Check[Validate request and access]
  Check -->|valid| Booking[Create or update booking]
  Check -->|invalid| Error[Return error]
  Booking --> DB[(PostgreSQL via Prisma)]
  Booking --> Event[Booking event history]
  Booking --> Audit[Audit log where action is audited]
  Booking --> Notify[Create notification]
  Notify --> NotificationDB[(Notification records)]
  Notify --> Online{User connected?}
  Online -->|yes| Push[Push notification event over WebSocket]
  Online -->|no| Later[Notification remains available to fetch]
  Booking --> Email[Send relevant email via SMTP]
  Email --> EmailLog[Record email delivery status]
  Event --> DB
  Audit --> DB
  NotificationDB --> DB
  EmailLog --> DB
```

Booking records connect residents to beds and preserve lifecycle timestamps and status. Home-leave records and booking events capture related lifecycle information. Email, notification, and audit records provide operational history. Specific side effects depend on the endpoint and action.

Booking creation sends a confirmation email when the resident has an email address. Check-in sends a welcome email with a complaint link, and check-out sends a goodbye email with a rating link, when an address is available. Near-end reminders require an email address. When a booking change request is submitted, all active employees with `bookings.approve` permission, plus global superadmins, receive a notification email with the request details. All outbound email is gated by the global `email_enabled` system setting, which staff toggle from the Email Logs page.

### Notification connection

```mermaid
sequenceDiagram
  participant UI as Frontend
  participant API as Express API
  participant Tickets as Socket ticket store
  participant WS as WebSocket endpoint
  participant DB as PostgreSQL

  UI->>API: Request single-use socket ticket
  API->>Tickets: Issue ticket for authenticated user
  API-->>UI: Ticket
  UI->>WS: Upgrade /ws/notifications?ticket=...
  WS->>Tickets: Consume and validate ticket
  alt Ticket valid
    WS-->>UI: Connected event
    API->>DB: Persist notification
    API->>WS: Send notification:new to user's sockets
    WS-->>UI: notification:new event
  else Ticket missing or invalid
    WS-->>UI: Reject upgrade (401)
  end
```

PostgreSQL is the durable source for notifications. If a user has no active socket connection, the notification service does not push it; the user can retrieve it later through the notification API.

## Entity relationship diagram

The ERD follows Prisma relations. `||--o{` denotes one-to-many, `||--o|` one-to-zero-or-one, and `}o--o{` denotes many-to-many through the named join entity. Fields shown are identifiers and relationship keys, with selected domain fields for readability.

```mermaid
erDiagram
  USER {
    string id PK
    string email UK
    string password
    boolean isActive
  }
  SITE {
    string id PK
    string name UK
    string code UK
  }
  EMPLOYEE {
    string id PK
    string userId FK,UK
    string siteId FK
    string name
  }
  RESIDENT {
    string id PK
    string email "nullable"
    string siteId FK
    string fullName
    string phone
  }
  ROLE {
    string id PK
    string siteId FK
    string name UK
  }
  PERMISSION {
    string id PK
    string name UK
  }
  EMPLOYEE_ROLE {
    string employeeId PK,FK
    string roleId PK,FK
  }
  ROLE_PERMISSION {
    string roleId PK,FK
    string permissionId PK,FK
  }
  EMPLOYEE_PERMISSION {
    string employeeId PK,FK
    string permissionId PK,FK
  }
  LOCATION {
    string id PK
    string siteId FK
    string name
  }
  FLOOR {
    string id PK
    string locationId FK
    int floorNumber
  }
  ROOM {
    string id PK
    string floorId FK
    string name
    boolean isBookable
  }
  BED {
    string id PK
    string roomId FK
    string name
    enum status
  }
  ROOM_ALLOCATION {
    string id PK
    string roomId FK,UK
    string purpose
  }
  BOOKING {
    string id PK
    string bookingNumber UK
    string residentId FK
    string bedId FK
    datetime startedAt
    datetime endedAt
    enum status
  }
  HOME_LEAVE {
    string id PK
    string bookingId FK
    datetime startedAt
    datetime returnedAt
    enum status
  }
  BOOKING_EVENT {
    string id PK
    string bookingId FK
    string actorUserId FK
    string action
  }
  COMPLAINT {
    string id PK
    string bookingId FK
    string assignedToId FK
    enum status
    enum priority
  }
  COMPLAINT_MESSAGE {
    string id PK
    string complaintId FK
    string userId FK
    boolean isInternal
  }
  BOOKING_RATING {
    string id PK
    string bookingId FK,UK
    int score
  }
  NOTIFICATION {
    string id PK
    string userId FK
    boolean isRead
    string type
  }
  AUDIT_LOG {
    string id PK
    string actorUserId FK
    string resource
    string action
  }
  EMAIL_LOG {
    string id PK
    string userId FK
    string bookingId FK
    string siteId FK
    enum status
  }
  SYSTEM_SETTING {
    string key PK
    string value
  }

  USER ||--o| EMPLOYEE : account
  SITE o|--o{ EMPLOYEE : scopes
  SITE o|--o{ ROLE : scopes
  SITE ||--o{ RESIDENT : serves
  SITE ||--o{ LOCATION : contains
  EMPLOYEE ||--o{ EMPLOYEE_ROLE : assigned
  ROLE ||--o{ EMPLOYEE_ROLE : includes
  ROLE ||--o{ ROLE_PERMISSION : grants
  PERMISSION ||--o{ ROLE_PERMISSION : included
  EMPLOYEE ||--o{ EMPLOYEE_PERMISSION : overrides
  PERMISSION ||--o{ EMPLOYEE_PERMISSION : assigned
  LOCATION ||--o{ FLOOR : contains
  FLOOR ||--o{ ROOM : contains
  ROOM ||--o{ BED : contains
  ROOM ||--o| ROOM_ALLOCATION : allocated
  RESIDENT ||--o{ BOOKING : makes
  BED ||--o{ BOOKING : reserved
  BOOKING ||--o{ HOME_LEAVE : records
  BOOKING ||--o{ BOOKING_EVENT : records
  USER o|--o{ BOOKING_EVENT : acts
  BOOKING ||--o{ COMPLAINT : concerns
  EMPLOYEE o|--o{ COMPLAINT : assigned
  COMPLAINT ||--o{ COMPLAINT_MESSAGE : contains
  USER ||--o{ COMPLAINT_MESSAGE : writes
  BOOKING ||--o| BOOKING_RATING : receives
  USER ||--o{ NOTIFICATION : receives
  USER o|--o{ AUDIT_LOG : performs
  USER o|--o{ EMAIL_LOG : associated
  BOOKING o|--o{ EMAIL_LOG : associated
  SITE o|--o{ EMAIL_LOG : associated
```

## Data ownership and key relationships

- A `User` is an employee authentication account. A `Resident` is a standalone booking profile with an optional email address and no login or user-owned notifications.
- Employees can belong to a site and receive roles and direct permissions. Roles can be site-scoped and grant permissions. The two join models allow multiple roles/permissions per employee.
- The physical hierarchy is `Site → Location → Floor → Room → Bed`. Rooms may have one optional `RoomAllocation`; each bed can have multiple booking records over time.
- A booking belongs to one resident and one bed. It can have home leaves, lifecycle events, complaints, email records, and at most one rating. Complaint threads contain messages and may be assigned to an employee.
- `AuditLog`, `Notification`, and `EmailLog` store operational records. `SystemSetting` stores application settings as key/value entries and has no foreign-key relation.

## Runtime and deployment

`backend-express/src/server.ts` creates the Express app and HTTP server, registers JSON and cookie parsing plus credentialed CORS, mounts API routers, and initializes the notification WebSocket handler. The API defaults to port `5000`. Prisma connects to PostgreSQL using `DATABASE_URL`; SMTP configuration is supplied through environment variables.

The Compose stack defines Caddy, frontend, backend, and PostgreSQL services on a private bridge network. PostgreSQL data is persisted in a named volume. Caddy and frontend are exposed to clients; backend and database are internal services. The frontend can use `VITE_API_BASE_URL`; when unset it uses same-origin requests in production and `http://localhost:5000` in development.
