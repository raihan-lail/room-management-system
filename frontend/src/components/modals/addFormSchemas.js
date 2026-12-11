/*
 * One place for every add and edit form in the app.
 * Each entry only describes the fields, so any table
 * can reuse AddModal without a dedicated modal file.
 */

const SITES = ["Donggi", "Site 2"];

const COUNTRIES = [
  "Indonesia",
  "Singapore",
  "Malaysia",
  "Japan",
  "France",
  "Australia",
  "United States",
  "Canada",
  "United Kingdom",
];

const DEPARTMENTS = [
  "Engineering",
  "Operations",
  "Finance",
  "HR",
  "HSE",
  "Logistics",
  "Admin",
  "IT",
  "Maintenance",
];

const MEAL_TYPES = ["indonesian", "asian", "western", "vegetarian"];

const GENDERS = ["Male", "Female"];

const ROLE_NAMES = ["Receptionist", "Reporting & Analytics", "Frontdesk Officer"];

const TIMEZONES = ["Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura"];

const CAMP_LOCATIONS = ["EAST-CAMP", "WEST-CAMP", "NORTH-CAMP", "SOUTH-CAMP"];

const ROOM_STATUSES = ["VACANT", "BOOKED", "OCCUPIED", "HOME_LEAVE", "ALLOCATED"];

const BOOKING_STATUSES = ["IN_REQUEST", "CONFIRMED", "IN_HOUSE", "CHECKED_OUT"];

const BOOKING_MEAL_TYPES = [
  "Full Board",
  "Half Board",
  "Breakfast",
  "Japanese",
  "Middle East",
];

const YES_NO = ["No", "Yes"];

const toTitles = (values) => values.map((title) => ({ title }));

const emptyGuest = {
  gender: "",
  country: "",
  site: "",
  dept: "",
  meal_type: "",
  email: "",
  phone: "",
};

let localHomeLeaveId = 100;

export const addFormSchemas = {
  resident: {
    entity: "Resident",
    title: "Add Resident",
    submitLabel: "Add Resident",
    fields: [
      { name: "name", label: "Name", type: "text", placeholder: "Full name", required: true },
      { name: "email", label: "Email", type: "email", placeholder: "Email address", required: true },
      { name: "phone", label: "Phone", type: "tel", placeholder: "+6281234567890", pattern: "\\+[1-9][0-9]{6,14}", title: "Enter an international number starting with +, followed by 7 to 15 digits.", helpText: "Optional. If provided, use an international number starting with +." },
      { name: "gender", label: "Gender", type: "select", options: GENDERS },
      { name: "country", label: "Country", type: "select", options: COUNTRIES },
      { name: "site", label: "Site", type: "select", options: SITES },
       { name: "company", label: "Company", type: "text", placeholder: "DSLNG", required: true },
      { name: "dept", label: "Dept", type: "select", options: DEPARTMENTS },
      { name: "meal_type", label: "Meal Type", type: "select", options: MEAL_TYPES },
    ],
  },

  employee: {
    entity: "Employee",
    title: "Add Employee",
    submitLabel: "Add Employee",
    fields: [
      { name: "name", label: "Name", type: "text", placeholder: "Full name", required: true },
      { name: "Email", label: "Email", type: "email", placeholder: "Email address", required: true },
      {name: "Password", label: "Password", type: "password",  required:true},
      { name: "Phone", label: "Phone", type: "tel", placeholder: "Phone number", required: true },
      { name: "Role", label: "Role", type: "select", options: ROLE_NAMES },
      { name: "Site", label: "Site", type: "select", options: SITES },
    ],
  },

  role: {
    entity: "Role",
    title: "Add Role",
    submitLabel: "Add Role",
    fields: [
      { name: "name", label: "Name", type: "text", placeholder: "Role name", required: true },
      { name: "description", label: "Description", type: "text", placeholder: "Description (optional)" },
    ],
  },

  site: {
    entity: "Site",
    title: "Add Site",
    submitLabel: "Add Site",
    fields: [
      { name: "name", label: "Site Name", type: "text", placeholder: "Site name", required: true },
      { name: "camp", label: "Camp Location", type: "select", options: CAMP_LOCATIONS },
      { name: "timezone", label: "Timezone", type: "select", options: TIMEZONES },
    ],
    /*
     * A site row is nested, so the flat form values
     * are reshaped before they reach the table, and
     * the first camp location is flattened back out
     * when the row is edited. The form edits one camp
     * location, so any further ones are kept as they
     * are instead of being dropped.
     */
    toFormValues: (row) => ({
      name: row.name ?? "",
      camp: row.locations?.[0]?.title ?? "",
      timezone: row.timezone ?? "",
    }),
    buildRow: ({ name, camp, timezone }, existing) => ({
      ...existing,
      name,
      locations: existing?.locations?.length
        ? existing.locations.map((location, index) =>
            index === 0 ? { title: camp } : location,
          )
        : [{ title: camp }],
      room_status: existing?.room_status ?? toTitles(ROOM_STATUSES),
      booking_status: existing?.booking_status ?? toTitles(BOOKING_STATUSES),
      timezone,
    }),
  },

  homeLeave: {
    entity: "Home Leave",
    title: "Add Home Leave",
    submitLabel: "Add Home Leave",
    fields: [
      { name: "name", label: "Resident Name", type: "text", placeholder: "Full name", required: true },
      { name: "started_at", label: "Started At", type: "date", required: true },
      { name: "ended_at", label: "Ended At", type: "date", required: true },
      { name: "reason", label: "Reason", type: "textarea", placeholder: "Reason (optional)" },
      { name: "approved_by", label: "Approved By", type: "text", placeholder: "Approver name" },
    ],
    /*
     * Home leave rows are keyed by booking id, which the
     * backend assigns later, so a local id is generated
     * to keep the row addressable while it is being created.
     * Editing keeps the id it already has.
     */
    buildRow: (values, existing) => ({
      ...values,
      booking_id:
        existing?.booking_id ?? `SD${String(localHomeLeaveId++).padStart(5, "0")}`,
    }),
  },

  booking: {
    entity: "Booking",
    title: "Add Booking",
    submitLabel: "Add Booking",
    fields: [
      { name: "room", label: "Room", type: "text", placeholder: "Room number", required: true },
      { name: "guest_name", label: "Resident Name", type: "text", placeholder: "Guest name", required: true },
      { name: "gender", label: "Gender", type: "select", options: GENDERS },
      { name: "country", label: "Country", type: "select", options: COUNTRIES },
      { name: "dept", label: "Dept", type: "select", options: DEPARTMENTS },
      { name: "meal_type", label: "Meal Type", type: "select", options: BOOKING_MEAL_TYPES },
      { name: "status", label: "Status", type: "select", options: BOOKING_STATUSES },
      { name: "started_at", label: "Start Date", type: "date", required: true },
      { name: "ended_at", label: "End Date", type: "date", required: true },
      { name: "notes", label: "Notes", type: "textarea", placeholder: "add notes (optional)" },
    ],
    /*
     * Guest details live in a nested object, so the
     * flat form values are folded back into it. Fields
     * the form does not show, such as the booking id
     * and the booking date, are kept untouched.
     */
    toFormValues: ({ room, guest, status, started_at, ended_at, notes }) => ({
      room: room ?? "",
      guest_name: guest?.name ?? "",
      gender: guest?.gender ?? "",
      country: guest?.country ?? "",
      site: guest?.site ?? "",
      dept: guest?.dept ?? "",
      meal_type: guest?.meal_type ?? "",
      email: guest?.email ?? "",
      phone: guest?.phone ?? "",
      status: status ?? "",
      started_at: started_at ?? "",
      ended_at: ended_at ?? "",
      notes: notes ?? "",
    }),
    buildRow: ({ room, guest_name, gender, country, site, dept, meal_type, email, phone, status, started_at, ended_at, notes }, existing) => ({
      id: existing?.id ?? Date.now(),
      booked_at:
        existing?.booked_at ??
        new Date().toISOString().slice(0, 10),
      room,
      guest: { ...emptyGuest, ...existing?.guest, name: guest_name, gender, country, site, dept, meal_type, email, phone },
      started_at,
      ended_at,
      status,
      notes,
    }),
  },
};

/*
 * The room form needs live data, so its locations and
 * floors are mapped from the locations endpoint and
 * passed in. Beds can only be set while creating a
 * room, so the field is optional.
 */
export function buildRoomSchema(locations = [], { includeBeds = true } = {}) {
  const locationOptions = locations.map((location) => ({
    value: location.id,
    label: location.name,
  }));

  const floorOptions = (values) => {
    const location = locations.find(
      (item) => item.id === values.locationId,
    );

    return (location?.floors ?? [])
      .filter((floor) => floor.isActive !== false)
      .map((floor) => ({
        value: floor.id,
        label: floor.name,
      }));
  };

  return {
    entity: "Room",
    title: "Add Room",
    submitLabel: "Add Room",
    fields: [
      { name: "name", label: "Room Number", type: "text", placeholder: "e.g. 101", required: true },
      {
        name: "type",
        label: "Room Type",
        type: "select",
        options: [
          { value: "Standard", label: "Standard" },
          { value: "VIP", label: "VIP" },
        ],
        defaultValue: "Standard",
        required: true,
      },
      { name: "locationId", label: "Location", type: "select", options: locationOptions, required: true },
      { name: "floorId", label: "Floor", type: "select", options: floorOptions, required: true },
      ...(includeBeds
        ? [
            {
              name: "numberOfBeds",
              label: "Number of Beds",
              type: "number",
              defaultValue: 1,
              min: 0,
              step: 1,
              required: true,
            },
          ]
        : []),
      { name: "description", label: "Description", type: "text", placeholder: "e.g. room" },
      { name: "row", label: "Row", type: "text", placeholder: "e.g. A" },
      { name: "isBookable", label: "Bookable", type: "select", options: YES_NO, defaultValue: "Yes" },
    ],
  };
}

/*
 * Room allocations can only target rooms that are not
 * bookable, so the options are mapped from the filtered
 * rooms fetched by the page. The room select is
 * searchable because allocation rooms are often spread
 * across locations and floors.
 */
export function buildRoomAllocationSchema(rooms = []) {
  const roomOptions = rooms.map((room) => {
    const location =
      room.floor?.location?.name ?? room.location?.name ?? "";

    return {
      value: room.id,
      label: location ? `${room.name} · ${location}` : room.name,
    };
  });

  return {
    entity: "Allocation",
    title: "Add Allocation",
    submitLabel: "Add Allocation",
    fields: [
      {
        name: "roomId",
        label: "Room",
        type: "select",
        options: roomOptions,
        defaultValue: "",
        placeholderOption: "Select a non-bookable room",
        searchable: true,
        searchPlaceholder: "Search by room number or location...",
        required: true,
      },
      { name: "purpose", label: "Purpose", type: "text", placeholder: "e.g. storage", required: true },
      { name: "description", label: "Description", type: "textarea", placeholder: "Description (optional)" },
      { name: "notes", label: "Notes", type: "textarea", placeholder: "Notes (optional)" },
    ],
  };
}

export function buildRow(schema, values, existing) {
  /*
   * Fields the form does not show, such as an id from
   * the backend, survive an edit because the existing
   * row is merged first.
   */
  return schema.buildRow ? schema.buildRow(values, existing) : { ...existing, ...values };
}

export function toFormValues(schema, row) {
  return schema.toFormValues ? schema.toFormValues(row) : row;
}
