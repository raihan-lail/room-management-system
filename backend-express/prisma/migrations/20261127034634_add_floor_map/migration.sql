-- CreateEnum
CREATE TYPE "MapObjectType" AS ENUM ('ROOM', 'BED', 'WALL', 'DOOR', 'STAIR', 'ELEVATOR', 'LABEL');

-- CreateTable
CREATE TABLE "FloorMap" (
    "id" TEXT NOT NULL,
    "floorId" TEXT NOT NULL,
    "width" DOUBLE PRECISION NOT NULL DEFAULT 1200,
    "height" DOUBLE PRECISION NOT NULL DEFAULT 800,
    "backgroundImage" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FloorMap_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FloorMapObject" (
    "id" TEXT NOT NULL,
    "floorMapId" TEXT NOT NULL,
    "type" "MapObjectType" NOT NULL,
    "roomId" TEXT,
    "bedId" TEXT,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "width" DOUBLE PRECISION NOT NULL,
    "height" DOUBLE PRECISION NOT NULL,
    "rotation" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "zIndex" INTEGER NOT NULL DEFAULT 0,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FloorMapObject_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FloorMap_floorId_key" ON "FloorMap"("floorId");

-- CreateIndex
CREATE INDEX "FloorMapObject_floorMapId_idx" ON "FloorMapObject"("floorMapId");

-- CreateIndex
CREATE INDEX "FloorMapObject_roomId_idx" ON "FloorMapObject"("roomId");

-- CreateIndex
CREATE INDEX "FloorMapObject_bedId_idx" ON "FloorMapObject"("bedId");

-- AddForeignKey
ALTER TABLE "FloorMap" ADD CONSTRAINT "FloorMap_floorId_fkey" FOREIGN KEY ("floorId") REFERENCES "Floor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorMapObject" ADD CONSTRAINT "FloorMapObject_floorMapId_fkey" FOREIGN KEY ("floorMapId") REFERENCES "FloorMap"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorMapObject" ADD CONSTRAINT "FloorMapObject_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorMapObject" ADD CONSTRAINT "FloorMapObject_bedId_fkey" FOREIGN KEY ("bedId") REFERENCES "Bed"("id") ON DELETE CASCADE ON UPDATE CASCADE;
