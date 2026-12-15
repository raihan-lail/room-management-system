import type { Response } from "express";

const residentAccessUnavailable = (_req: unknown, res: Response): void => {
  res.status(403).json({
    message: "Resident accounts are not supported. Use the booking feedback link provided by email.",
  });
};

export const getMyProfile = residentAccessUnavailable;
export const getMyBookings = residentAccessUnavailable;
export const getMyCurrentBooking = residentAccessUnavailable;
export const getMyBookingById = residentAccessUnavailable;
export const getMyHomeLeaves = residentAccessUnavailable;
export const createResidentComplaint = residentAccessUnavailable;
export const getMyComplaints = residentAccessUnavailable;
export const getMyComplaintById = residentAccessUnavailable;
export const createBookingRating = residentAccessUnavailable;
export const getMyBookingRatings = residentAccessUnavailable;
