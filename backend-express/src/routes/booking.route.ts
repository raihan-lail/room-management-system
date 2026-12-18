import { Router } from "express";
import { authenticate } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/permission.middleware.js";
import { requestBookingArchive, requestBookingCancellation, requestBookingExtension } from "../controllers/booking-approval.controller.js";
import { bulkDeleteBookings, bulkDeleteHomeLeaves, checkInBooking, checkOutBooking, createBooking, deleteBooking, deleteHomeLeave, exportBookingsToExcel, exportDailyCheckInOutToExcel, exportFrontDeskToExcel, exportHomeLeavesToExcel, getBookingById, importBookingsForExistingResidents, importBookingsFromExcel, listBookings, listHomeLeaves, returnFromHomeLeave, sendNearEndReminder, startHomeLeave } from "../controllers/booking.controller";
import { upload } from "../utils/excel.js";

const bookingRouter = Router();

bookingRouter.use(authenticate)

bookingRouter.get("/", requirePermission("bookings.read"), listBookings);
bookingRouter.post("/import", requirePermission("bookings.import"), upload.single("file"), importBookingsFromExcel);
bookingRouter.post("/import/existing-residents", requirePermission("bookings.import"), upload.single("file"), importBookingsForExistingResidents);
bookingRouter.get("/export", requirePermission("bookings.export"), exportBookingsToExcel);
bookingRouter.get("/frontdesk/export", requirePermission("bookings.export"), exportFrontDeskToExcel);
bookingRouter.get("/daily-activity/export", requirePermission("bookings.export"), exportDailyCheckInOutToExcel);
bookingRouter.get("/home-leaves/export", requirePermission("home.leaves"), exportHomeLeavesToExcel);
bookingRouter.get("/home-leaves", requirePermission("home.leaves"), listHomeLeaves);
bookingRouter.delete("/home-leaves", requirePermission("home.leaves"), bulkDeleteHomeLeaves);
bookingRouter.delete("/home-leaves/:id", requirePermission("home.leaves"), deleteHomeLeave);
bookingRouter.get("/:id", requirePermission("bookings.read"), getBookingById );
bookingRouter.post("/", requirePermission("bookings.create"), createBooking);
bookingRouter.delete("/", requirePermission("bookings.delete"), bulkDeleteBookings);
bookingRouter.delete("/:id", requirePermission("bookings.delete"), deleteBooking);
bookingRouter.post("/:id/check-in", requirePermission("bookings.create"), checkInBooking);
bookingRouter.post("/:id/cancel", requirePermission("bookings.create"), requestBookingCancellation);
bookingRouter.post("/:id/home-leaves", requirePermission("home.leaves"), startHomeLeave);
bookingRouter.post("/:id/return-from-leave", requirePermission("home.leaves"), returnFromHomeLeave);
bookingRouter.post("/:id/extend", requirePermission("bookings.create"), requestBookingExtension);
bookingRouter.post("/:id/send-reminder", requirePermission("bookings.create"), sendNearEndReminder);
bookingRouter.post("/:id/check-out", requirePermission("bookings.create"), checkOutBooking);
bookingRouter.post("/:id/archive", requirePermission("bookings.create"), requestBookingArchive);

export default bookingRouter;
