import type { Response } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import type { AuthRequest } from "../middleware/auth.middleware.js";

import {
  getActorOrRespond,
  handlePrismaError,
  isGlobalSuperadmin,
} from "../utils/actor.js";
import { notifyActor } from "../services/notification.service.js";
import { auditActor } from "../services/audit.service.js";
import * as XLSX from "xlsx";



import { isValidEmail, normalizeEmail, normalizeHeader, parseGender, readString } from "../utils/excel.js";
import type { ImportResidentRow, ResidentRowError } from "../types/resident.type.js";
import {
  optionalString,
  residentSiteFilter,
  residentSiteScope,
} from "../helpers/resident.helper.js";
import {
  deleteBookingDependents,
  refreshBedStatus,
} from "../helpers/booking.helper.js";

const RESIDENT_SORT_KEYS = new Set([
  "fullName",
  "email",
  "phone",
  "gender",
  "nationality",
  "mealType",
  "company",
  "department",
  "title",
]);

function getResidentOrderBy(
  sortBy: string,
  sortOrder: Prisma.SortOrder,
): Prisma.ResidentOrderByWithRelationInput[] | null {
  const tieBreaker: Prisma.ResidentOrderByWithRelationInput = { id: "asc" };

  switch (sortBy) {
    case "fullName":
      return [{ fullName: sortOrder }, tieBreaker];
    case "email":
      return [{ email: sortOrder }, tieBreaker];
    case "phone":
      return [{ phone: sortOrder }, tieBreaker];
    case "gender":
      return [{ gender: sortOrder }, tieBreaker];
    case "nationality":
      return [{ nationality: sortOrder }, tieBreaker];
    case "mealType":
      return [{ mealType: sortOrder }, tieBreaker];
    case "company":
      return [{ company: sortOrder }, tieBreaker];
    case "department":
      return [{ department: sortOrder }, tieBreaker];
    case "title":
      return [{ title: sortOrder }, tieBreaker];
    default:
      return null;
  }
}

export async function listResidents(req: AuthRequest, res: Response) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const page = Math.max(
      1,
      Number.parseInt(String(req.query.page ?? "1"), 10) || 1,
    );
    const pageSize = Math.min(
      100,
      Math.max(
        1,
        Number.parseInt(String(req.query.pageSize ?? "20"), 10) || 20,
      ),
    );

    const search =
      typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";

    const sortBy =
      typeof req.query.sortBy === "string" ? req.query.sortBy.trim() : "";
    const sortOrderParam =
      typeof req.query.sortOrder === "string"
        ? req.query.sortOrder.trim()
        : "";

    if (sortBy && !RESIDENT_SORT_KEYS.has(sortBy)) {
      return res.status(400).json({ message: "Invalid sort field." });
    }

    if (
      sortOrderParam &&
      sortOrderParam !== "asc" &&
      sortOrderParam !== "desc"
    ) {
      return res.status(400).json({ message: "Invalid sort order." });
    }

    const sortOrder: Prisma.SortOrder =
      sortOrderParam === "desc" ? "desc" : "asc";
    const orderBy = sortBy ? getResidentOrderBy(sortBy, sortOrder) : null;

    const siteId =
      typeof req.query.siteId === "string" ? req.query.siteId : undefined;

    const genderSearch = search ? parseGender(search) : null;

    const where: Prisma.ResidentWhereInput = {
      ...residentSiteFilter(actor),
      ...(siteId ? { siteId } : {}),
      ...(search
        ? {
            OR: [
              { fullName: { contains: search, mode: "insensitive" } },
              { phone: { contains: search, mode: "insensitive" } },
              { nationality: { contains: search, mode: "insensitive" } },
              { mealType: { contains: search, mode: "insensitive" } },
              { company: { contains: search, mode: "insensitive" } },
              { department: { contains: search, mode: "insensitive" } },
              { title: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              ...(genderSearch ? [{ gender: genderSearch }] : []),
            ],
          }
        : {}),
    };

    if (req.query.idsOnly === "true") {
      const residents = await prisma.resident.findMany({
        where,
        select: { id: true },
      });

      return res.json({ ids: residents.map((resident) => resident.id) });
    }

    const [residents, total] = await prisma.$transaction([
      prisma.resident.findMany({
        where,
        include: {
          site: {
            select: { id: true, name: true },
          },
        },
        orderBy: orderBy ?? { fullName: "asc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.resident.count({ where }),
    ]);

    return res.json({
      residents,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    return handlePrismaError(error, res);
  }
}

// GET /api/residents/:id
export async function getResident(req: AuthRequest, res: Response) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const resident = await prisma.resident.findFirst({
      where: {
        id: req.params.id as string,
        ...residentSiteFilter(actor),
      },
      include: {
        site: {
          select: { id: true, name: true },
        },
      },
    });

    if (!resident) {
      return res.status(404).json({ message: "Resident not found" });
    }

    return res.json({ resident });
  } catch (error) {
    return handlePrismaError(error, res, {
      notFound: "Resident not found",
    });
  }
}

// POST /api/residents
export async function createResident(req: AuthRequest, res: Response) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const {
      email,
      siteId,
      fullName,
      gender,
      phone,
      nationality,
      mealType,
      company,
      department,
      title,
    } = req.body;

    if (
      email != null && typeof email !== "string" ||
      typeof siteId !== "string" ||
      !siteId ||
      typeof fullName !== "string" ||
      !fullName.trim()
    ) {
      return res.status(400).json({
        message:
          "siteId and fullName are required; email must be a valid email when provided.",
      });
    }

    if (
      phone != null && typeof phone !== "string" ||
      nationality != null && typeof nationality !== "string" ||
      company != null && typeof company !== "string" ||
      department != null && typeof department !== "string" ||
      title != null && typeof title !== "string"
    ) {
      return res.status(400).json({
        message: "Phone, nationality, company, department, and title must be strings when provided.",
      });
    }

    if (typeof phone === "string" && phone.trim().length > 50) {
      return res.status(400).json({ message: "Phone cannot exceed 50 characters." });
    }

    

    // A non-global administrator can only create residents in their own site.
    if (!isGlobalSuperadmin(actor) && actor.siteId !== siteId) {
      return res.status(403).json({
        message: "You cannot create residents for another site.",
      });
    }

    const site = await prisma.site.findUnique({
      where: { id: siteId },
      select: { id: true, name: true },
    });

    if (!site) {
      return res.status(400).json({ message: "Site not found." });
    }

    const normalizedEmail = typeof email === "string" && email.trim()
      ? normalizeEmail(email)
      : null;
    if (normalizedEmail && !isValidEmail(normalizedEmail)) {
      return res.status(400).json({ message: "A valid email is required when provided." });
    }
    if (normalizedEmail && await prisma.resident.findFirst({ where: { email: normalizedEmail, siteId }, select: { id: true } })) {
      return res.status(409).json({ message: "A resident with this email already exists at this site." });
    }

    const resident = await prisma.resident.create({
        data: {
          siteId,
          email: normalizedEmail,
          fullName: fullName.trim(),
          gender,
          phone: optionalString(phone) ?? null,
          
          nationality: optionalString(nationality) ?? null,
          mealType: mealType ?? null,
          company: optionalString(company) ?? null,
          department: optionalString(department) ?? null,
          title: optionalString(title) ?? null,
        },
        include: {
          site: {
            select: { id: true, name: true },
          },
        },
      });

    await notifyActor(req, {
      title: "Resident Created",
      message: `Resident ${resident.fullName} was created successfully.`,
      type: "SUCCESS",
    });

    await auditActor(req, actor, {
      action: "create",
      resource: "resident",
      resourceId: resident.id,
      description: `Resident ${resident.fullName} created for site ${site.name}`,
      after: resident,
    });

    return res.status(201).json({
      message: "Resident created successfully.",
      resident,
    });
  } catch (error) {
    return handlePrismaError(error, res, {
      duplicate: "A resident with this email already exists at this site.",
      conflict: "Cannot create the resident.",
    });
  }
}

// PATCH /api/residents/:id
export async function updateResident(req: AuthRequest, res: Response) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const id = req.params.id as string;

    const before = await prisma.resident.findFirst({
      where: {
        id,
        ...residentSiteFilter(actor),
      },
    });

    if (!before) {
      return res.status(404).json({ message: "Resident not found" });
    }

    const {
      fullName,
      nationality,
      mealType,
      company,
      department,
      title,
      siteId,
      email,
    } = req.body;

    if (email !== undefined && email !== null && typeof email !== "string") {
      return res.status(400).json({ message: "email must be a string or null." });
    }
    const normalizedEmail = email === undefined
      ? undefined
      : typeof email === "string" && email.trim()
        ? normalizeEmail(email)
        : null;
    if (normalizedEmail && !isValidEmail(normalizedEmail)) {
      return res.status(400).json({ message: "A valid email is required when provided." });
    }
    if (
      siteId !== undefined &&
      (typeof siteId !== "string" || !siteId.trim())
    ) {
      return res.status(400).json({ message: "Invalid siteId." });
    }

    const targetSiteId: string = siteId ?? before.siteId;

    if (normalizedEmail && await prisma.resident.findFirst({
      where: { email: normalizedEmail, siteId: targetSiteId, id: { not: id } },
      select: { id: true },
    })) {
      return res.status(409).json({ message: "A resident with this email already exists at this site." });
    }

    if (
      !isGlobalSuperadmin(actor) &&
      targetSiteId !== actor.siteId
    ) {
      return res.status(403).json({
        message: "You cannot move a resident to another site.",
      });
    }

    if (
      fullName !== undefined &&
      (typeof fullName !== "string" || !fullName.trim())
    ) {
      return res.status(400).json({ message: "fullName cannot be empty." });
    }

    const stringFields = {
      nationality,
      company,
      department,
      title,
    };

    for (const [field, value] of Object.entries(stringFields)) {
      if (value !== undefined && value !== null && typeof value !== "string") {
        return res.status(400).json({
          message: `${field} must be a string or null.`,
        });
      }
    }

    if (siteId !== undefined) {
      const site = await prisma.site.findUnique({
        where: { id: targetSiteId },
        select: { id: true },
      });

      if (!site) {
        return res.status(400).json({ message: "Site not found." });
      }
    }

    const after = await prisma.resident.update({
      where: { id },
      data: {
        ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
        ...(fullName !== undefined ? { fullName: fullName.trim() } : {}),
        ...(siteId !== undefined ? { siteId: targetSiteId } : {}),
        ...(nationality !== undefined
          ? { nationality: optionalString(nationality) ?? null }
          : {}),
        ...(mealType !== undefined ? { mealType } : {}),
        ...(company !== undefined
          ? { company: optionalString(company) ?? null }
          : {}),
        ...(department !== undefined
          ? { department: optionalString(department) ?? null }
          : {}),
        ...(title !== undefined
          ? { title: optionalString(title) ?? null }
          : {}),
      },
      include: { site: { select: { id: true, name: true } } },
    });

    await notifyActor(req, {
      title: "Resident Updated",
      message: `Resident ${after.fullName} was updated successfully.`,
      type: "INFO",
    });

    await auditActor(req, actor, {
      action: "update",
      resource: "resident",
      resourceId: after.id,
      description: `Resident ${after.fullName} updated`,
      before,
      after,
    });

    return res.json({
      message: "Resident updated successfully.",
      resident: after,
    });
  } catch (error) {
    return handlePrismaError(error, res, {
      notFound: "Resident not found",
    });
  }
}

async function deleteResidentRecords(
  tx: Prisma.TransactionClient,
  residents: Array<{ id: string }>,
): Promise<void> {
  if (!residents.length) return;

  const residentIds = residents.map((resident) => resident.id);
  const bookings = await tx.booking.findMany({
    where: { residentId: { in: residentIds } },
    select: { id: true, bedId: true },
  });
  const bookingIds = bookings.map((booking) => booking.id);

  if (bookingIds.length) {
    await deleteBookingDependents(tx, bookingIds);
    await tx.booking.deleteMany({ where: { id: { in: bookingIds } } });
  }

  await tx.resident.deleteMany({ where: { id: { in: residentIds } } });

  const bedIds = [...new Set(bookings.map((booking) => booking.bedId))];
  for (const bedId of bedIds) {
    await refreshBedStatus(tx, bedId);
  }
}

// DELETE /api/resident/:id
// Permanently delete the resident and dependent records.
export async function deleteResident(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const resident = await prisma.$transaction(async (tx) => {
      const existing = await tx.resident.findFirst({
        where: {
          id: req.params.id as string,
          ...residentSiteFilter(actor),
        },
        select: {
          id: true,
          fullName: true,
          email: true,
        },
      });

      if (!existing) {
        throw Object.assign(new Error("Resident not found"), {
          statusCode: 404,
        });
      }

      await deleteResidentRecords(tx, [existing]);
      return existing;
    });

    await notifyActor(req, {
      title: "Resident Deleted",
      message: `Resident ${resident.fullName} was permanently deleted.`,
      type: "WARNING",
    });

    await auditActor(req, actor, {
      action: "delete",
      resource: "resident",
      resourceId: resident.id,
      description: `Resident ${resident.fullName} permanently deleted`,
      before: resident,
    });

    return res.json({
      message: "Resident deleted successfully.",
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      return res.status(statusCode).json({ message: (error as Error).message });
    }

    return handlePrismaError(error, res, {
      notFound: "Resident not found",
    });
  }
}

export async function bulkDeleteResidents(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [
      ...new Set<string>(
        rawIds.filter(
          (id: unknown): id is string =>
            typeof id === "string" && id.trim().length > 0,
        ),
      ),
    ];

    if (!ids.length) {
      return res.status(400).json({
        message: "Select at least one resident to delete.",
      });
    }

    const residents = await prisma.$transaction(async (tx) => {
      const existing = await tx.resident.findMany({
        where: {
          id: { in: ids },
          ...residentSiteFilter(actor),
        },
        select: {
          id: true,
          fullName: true,
        },
      });

      if (existing.length !== ids.length) {
        throw Object.assign(
          new Error("One or more residents were not found."),
          { statusCode: 404 },
        );
      }

      await deleteResidentRecords(tx, existing);
      return existing;
    });

    await notifyActor(req, {
      title: "Residents Deleted",
      message: `${residents.length} residents were permanently deleted.`,
      type: "WARNING",
    });

    await auditActor(req, actor, {
      action: "delete",
      resource: "resident",
      description: `${residents.length} residents permanently deleted`,
      before: residents,
    });

    return res.json({
      message: `${residents.length} residents deleted successfully.`,
      deleted: residents.length,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      return res.status(statusCode).json({ message: (error as Error).message });
    }

    return handlePrismaError(error, res, {
      notFound: "Resident not found",
    });
  }
}

export async function importResidentsFromExcel(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    if (!req.file) {
      return res.status(400).json({
        message: "Please upload an Excel file.",
      });
    }

    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) {
      return res.status(400).json({
        message: "Only .xlsx files are supported.",
      });
    }

    let rawRows: Record<string, unknown>[];

    try {
      const workbook = XLSX.read(req.file.buffer, {
        type: "buffer",
      });

      const firstSheet = workbook.SheetNames[0];

      if (!firstSheet) {
        return res.status(400).json({
          message: "The workbook contains no worksheet.",
        });
      }

      rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        workbook.Sheets[firstSheet],
        { defval: "" },
      );
    } catch {
      return res.status(400).json({
        message: "Unable to read the Excel file.",
      });
    }

    if (rawRows.length === 0) {
      return res.status(400).json({
        message: "The worksheet contains no resident rows.",
      });
    }

    if (rawRows.length > 1000) {
      return res.status(400).json({
        message: "A maximum of 1,000 residents can be imported per file.",
      });
    }

    const rows = rawRows.map((raw) => {
      const normalized: Record<string, unknown> = {};

      for (const [key, value] of Object.entries(raw)) {
        normalized[normalizeHeader(key)] = value;
      }

      return normalized;
    });

    const requiredHeaders = [
      "fullname",
      "mealtype",
      "sitename",
      "nationality",
      "company",
      "department",
      "title",
    ];

    const headers = new Set(Object.keys(rows[0] ?? {}));
    const missingHeaders = requiredHeaders.filter(
      (header) => !headers.has(header),
    );

    if (missingHeaders.length > 0) {
      return res.status(400).json({
        message: "Required Excel columns are missing.",
        missingColumns: missingHeaders,
        requiredColumns: requiredHeaders,
      });
    }

    const errors: ResidentRowError[] = [];
    const parsedRows: Array<ImportResidentRow & { excelRow: number }> = [];
    const seenEmails = new Set<string>();

    for (let index = 0; index < rows.length; index++) {
      const raw = rows[index];
      const excelRow = index + 2;

      const resident: ImportResidentRow = {
        fullName: readString(raw.fullname),
        email: normalizeEmail(readString(raw.email)),
        phone: readString(raw.phone),
        gender: readString(raw.gender).toUpperCase(),
        mealType: readString(raw.mealtype).toUpperCase(),
        siteName: readString(raw.sitename),
        nationality: readString(raw.nationality),
        company: readString(raw.company),
        department: readString(raw.department),
        title: readString(raw.title),
      };
      const parsedGender = parseGender(raw.gender);
      const rowErrors: string[] = [];

      if (!resident.fullName) rowErrors.push("fullName is required.");
      if (readString(raw.gender) && !parsedGender) {
        rowErrors.push("gender must be MALE, FEMALE, or OTHER when provided.");
      }
      if (resident.email && !isValidEmail(resident.email)) {
        rowErrors.push("A valid email is required when provided.");
      }
      if (!resident.siteName) rowErrors.push("siteName is required.");

      if (resident.fullName.length > 150) {
        rowErrors.push("fullName cannot exceed 150 characters.");
      }
      if (resident.email && resident.email.length > 254) {
        rowErrors.push("email cannot exceed 254 characters.");
      }
      if (resident.phone.length > 50) {
        rowErrors.push("phone cannot exceed 50 characters.");
      }

      if (resident.email) {
        if (seenEmails.has(resident.email)) {
          rowErrors.push("Duplicate email in this Excel file.");
        } else {
          seenEmails.add(resident.email);
        }
      }

      if (rowErrors.length > 0) {
        for (const message of rowErrors) {
          errors.push({
            row: excelRow,
            fullName: resident.fullName,
            message,
          });
        }
        continue;
      }

      parsedRows.push({ ...resident, excelRow });
    }

    // Resolve sites and enforce the importing employee's site scope.
    const sites = await prisma.site.findMany({
      where: residentSiteScope(actor),
      select: { id: true, name: true },
    });

    const sitesByName = new Map<string, typeof sites>();

    for (const site of sites) {
      const key = site.name.trim().toLowerCase();
      const matches = sitesByName.get(key) ?? [];
      matches.push(site);
      sitesByName.set(key, matches);
    }

    const resolvedRows: Array<{
      resident: ImportResidentRow & { excelRow: number };
      siteId: string;
    }> = [];

    for (const resident of parsedRows) {
      const matchingSites =
        sitesByName.get(resident.siteName.toLowerCase()) ?? [];

      if (matchingSites.length === 0) {
        errors.push({
          row: resident.excelRow,
          fullName: resident.fullName,
          message:
            "Site not found or you are not authorized to manage this site.",
        });
        continue;
      }

      if (matchingSites.length > 1) {
        errors.push({
          row: resident.excelRow,
          fullName: resident.fullName,
          message:
            "This site name is ambiguous. Please use a unique site name.",
        });
        continue;
      }

      resolvedRows.push({
        resident,
        siteId: matchingSites[0].id,
      });
    }

    if (errors.length > 0) {
      return res.status(400).json({
        message: "Resident import validation failed. No residents were created.",
        totalRows: rawRows.length,
        validRows: resolvedRows.length,
        errorCount: errors.length,
        errors,
      });
    }

    if (resolvedRows.length === 0) {
      return res.status(400).json({
        message: "There are no residents to import.",
      });
    }

    const createdResidents = await prisma.$transaction(
      async (tx) => {
        const created = [];

        for (const { resident, siteId } of resolvedRows) {
          const createdResident = await tx.resident.create({
            data: {
              email: resident.email || null,
              siteId,
              fullName: resident.fullName,
              phone: resident.phone || null,
              gender: parseGender(resident.gender),
              nationality: resident.nationality || null,
              company: resident.company || null,
              mealType: resident.mealType || null,
              department: resident.department || null,
              title: resident.title || null,
            },
          });

          created.push(createdResident);
        }

        return created;
      },
      { maxWait: 10000, timeout: 60000 },
    );

    await notifyActor(req, {
      title: "Resident Import Completed",
      message: `${createdResidents.length} residents were imported successfully.`,
      type: "SUCCESS",
    });

    await auditActor(req, actor, {
      action: "import",
      resource: "resident",
      description: `Imported ${createdResidents.length} residents from Excel`,
      after: {
        filename: req.file.originalname,
        importedCount: createdResidents.length,
        residentIds: createdResidents.map(
          (resident) => resident.id,
        ),
      },
    });

    return res.status(201).json({
      message: "Residents imported successfully.",
      importedResidents: createdResidents.length,
    });
  } catch (error) {
    return handlePrismaError(error, res, {
      conflict: "Unable to import residents because of a database conflict.",
    });
  }
}

export async function exportResidentsToExcel(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const search =
      typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";

    const requestedSiteId =
      typeof req.query.siteId === "string"
        ? req.query.siteId.trim()
        : "";

    const nationality =
      typeof req.query.nationality === "string"
        ? req.query.nationality.trim()
        : typeof req.query.country === "string"
          ? req.query.country.trim()
          : "";

    // Non-global employees cannot export another site's residents.
    if (
      requestedSiteId &&
      !isGlobalSuperadmin(actor) &&
      requestedSiteId !== actor.siteId
    ) {
      return res.status(403).json({
        message: "You cannot export residents from another site.",
      });
    }

    const where: Prisma.ResidentWhereInput = {
      ...residentSiteFilter(actor),
      ...(requestedSiteId ? { siteId: requestedSiteId } : {}),
      ...(nationality
        ? { nationality: { equals: nationality, mode: "insensitive" } }
        : {}),
      ...(search
        ? {
            OR: [
              {
                fullName: {
                  contains: search,
                  mode: "insensitive",
                },
              },
              {
                phone: {
                  contains: search,
                  mode: "insensitive",
                },
              },
              {
                nationality: {
                  contains: search,
                  mode: "insensitive",
                },
              },
              {
                company: {
                  contains: search,
                  mode: "insensitive",
                },
              },
              {
                department: {
                  contains: search,
                  mode: "insensitive",
                },
              },
              {
                title: {
                  contains: search,
                  mode: "insensitive",
                },
              },
              { email: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const residents = await prisma.resident.findMany({
      where,
      select: {
        id: true,
        fullName: true,
        phone: true,
        gender: true,
        nationality: true,
        mealType: true,
        company: true,
        department: true,
        title: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        email: true,
        site: {
          select: {
            name: true,
            code: true,
          },
        },
      },
      orderBy: [{ fullName: "asc" }],
    });

    if (residents.length === 0) {
      return res.status(400).json({
        message: search
          ? "No residents match the selected filters. Nothing to export."
          : "There are no residents to export.",
      });
    }

    const rows = residents.map((resident) => ({
      residentId: resident.id,
      fullName: resident.fullName,
      email: resident.email ?? "",
      phone: resident.phone,
      gender: resident.gender,
      nationality: resident.nationality ?? "",
      mealType: resident.mealType,
      company: resident.company ?? "",
      department: resident.department ?? "",
      title: resident.title ?? "",
      status: resident.status ?? "",
      siteName: resident.site?.name ?? "",
      siteCode: resident.site?.code ?? "",
      createdAt: resident.createdAt.toISOString(),
      updatedAt: resident.updatedAt.toISOString(),
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(rows);

    worksheet["!cols"] = [
      { wch: 28 }, // residentId
      { wch: 25 }, // fullName
      { wch: 32 }, // email
      { wch: 18 }, // phone
      { wch: 12 }, // gender
      { wch: 18 }, // nationality
      { wch: 18 }, // mealType
      { wch: 25 }, // company
      { wch: 22 }, // department
      { wch: 20 }, // title
      { wch: 16 }, // status
      { wch: 20 }, // siteName
      { wch: 16 }, // siteCode
      { wch: 24 }, // createdAt
      { wch: 24 }, // updatedAt
    ];

    XLSX.utils.book_append_sheet(workbook, worksheet, "Residents");

    const buffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xlsx",
    });

    const filename = `residents-${new Date()
      .toISOString()
      .slice(0, 10)}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${filename}"`,
    );
    res.setHeader("Cache-Control", "no-store");

    await notifyActor(req, {
      title: "Resident data export successfully",
      message: `${residents.length} residents exported successfully`,
      type: "SUCCESS",
    });

    await auditActor(req, actor, {
      action: "Export",
      resource: "resident",
      description: `exported ${residents.length} residents to an excel file`, 
    })

    return res.status(200).send(buffer);
  } catch (error) {
    return handlePrismaError(error, res);
  }
}
