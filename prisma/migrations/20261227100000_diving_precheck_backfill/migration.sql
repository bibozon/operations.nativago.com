-- Contacto previo obligatorio en el buceo que ya existía (misma regla que services/catalog/divingRule.ts → isDiving).
-- Solo enciende `precheckRequired`; no toca nada más. Se puede repetir.
UPDATE "Experience" e SET "precheckRequired" = true
FROM "Category" c
WHERE c."id" = e."categoryId" AND e."precheckRequired" = false
  AND ((c."slug" = 'buceo' AND e."title" !~* 'snorkel')
    OR e."title" ~* '\m(batismo|bautismo|bautizo|fun ?dive|scuba|cilindro|buceo|mergulho (aut[oô]nomo|noturno|certificado))\M');
