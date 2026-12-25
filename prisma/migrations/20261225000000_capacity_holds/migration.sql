-- Bloqueos de cupo (paso 2 del calendario). ADITIVA: solo crea una tabla nueva; no toca datos existentes.
-- CreateTable
CREATE TABLE "CapacityHold" (
    "id" TEXT NOT NULL,
    "experienceId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "spots" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "externalRef" TEXT,
    "note" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CapacityHold_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CapacityHold_experienceId_startsAt_idx" ON "CapacityHold"("experienceId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "CapacityHold_experienceId_source_externalRef_key" ON "CapacityHold"("experienceId", "source", "externalRef");

-- AddForeignKey
ALTER TABLE "CapacityHold" ADD CONSTRAINT "CapacityHold_experienceId_fkey" FOREIGN KEY ("experienceId") REFERENCES "Experience"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
