-- Operación: grupos en el check-in, motivos de cancelación, contacto previo (buceo) y salida atrasada.
-- ADITIVA: columnas vacías o con valor por defecto y una tabla nueva; no toca datos existentes.
-- AlterTable
ALTER TABLE "Experience" ADD COLUMN     "precheckRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "requirements" TEXT;

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "cancelCode" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "cancelledBy" TEXT,
ADD COLUMN     "guestsArrived" INTEGER;

-- AlterTable
ALTER TABLE "AvailabilitySlot" ADD COLUMN     "delayedTo" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "BookingPrecheck" (
    "id" TEXT NOT NULL,
    "bookingId" INTEGER NOT NULL,
    "result" TEXT NOT NULL,
    "clearedGuests" INTEGER NOT NULL DEFAULT 0,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookingPrecheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BookingPrecheck_bookingId_key" ON "BookingPrecheck"("bookingId");

-- AddForeignKey
ALTER TABLE "BookingPrecheck" ADD CONSTRAINT "BookingPrecheck_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
