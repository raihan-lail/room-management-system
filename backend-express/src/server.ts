import "dotenv/config";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import authRouter from "./routes/auth.route";
import employeeRouter from "./routes/employee.route";
import roleRouter from "./routes/role.route";
import siteRouter from "./routes/site.route";
import permissionRouter from "./routes/permission.route";
import locationRouter from "./routes/location.route";
import notificationRouter from "./routes/notification.route";
import auditRouter from "./routes/audit.route";
import { setupNotificationSocket } from "./websocket/notification.socket";
import { startScheduledHomeLeaveProcessor } from "./services/home-leave-scheduler.service";
import { createServer } from "node:http";
import roomRouter from "./routes/room.route";
import bedRouter from "./routes/bed.route";
import roomAllocationRouter from "./routes/room-allocation.route";
import residentRouter from "./routes/resident.route";
import bookingRouter from "./routes/booking.route";
import bookingApprovalRouter from "./routes/booking-approval.route";
import dashboardRouter from "./routes/dashboard.route";
import emailLogRouter from "./routes/email-log.route";
import feedbackRouter from "./routes/feedback.route";
import complaintRouter from "./routes/complaints.route";
import ratingRouter from "./routes/rating.route";
import floorMapRouter from "./routes/floor-map.route";


const app = express();

const server = createServer(app);

setupNotificationSocket(server);

app.use(cors(
    {
         origin: (process.env.CORS_ORIGINS || "").split(",").filter(Boolean),
        credentials: true
    }
));
app.use(express.json());
app.use(cookieParser());

app.use("/api/auth", authRouter);
app.use("/api/employee", employeeRouter);
app.use("/api/role", roleRouter);
app.use("/api/site", siteRouter);
app.use("/api/permission", permissionRouter);
app.use("/api/location", locationRouter);
app.use("/api/rooms", roomRouter);
app.use("/api/bed", bedRouter);
app.use("/api/notification", notificationRouter);
app.use("/api/audit", auditRouter);
app.use("/api/room-allocation", roomAllocationRouter);
app.use("/api/resident", residentRouter);
app.use("/api/booking", bookingRouter);
app.use("/api/booking-approval", bookingApprovalRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/email-log", emailLogRouter);
app.use("/api/feedback", feedbackRouter);
app.use("/api/complaint", complaintRouter);
app.use("/api/rating", ratingRouter);
app.use("/api/floors", floorMapRouter);



app.get("/", (_req, res) => {
  res.json({
    message: "API is running"
  });
});

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  startScheduledHomeLeaveProcessor();
});
