// Buceo en NativaGo (decisión del dueño, 27-dic-2026): solo BATISMO (quien nunca buceó) y FUN DIVE (quien ya está
// certificado). Cursos y certificaciones se tratan directamente con el centro de buceo: aquí no se publican ni se reservan.
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const DIVING = /\b(mergulh\w*|buceo|bucear|scuba|diving)\b/;
const COURSE = /\b(cursos?|courses?|formacao|formacion|divemaster|(tirar|obter|emissao de|obtener) (a |sua |la |tu )?(certifica\w+|credencia\w+))\b/;

/** ¿El título vende un curso de buceo? Solo el título decide el bloqueo: una descripción puede decir «não é curso». */
export function isDivingCourse(a: { title: string; categorySlug?: string | null }): boolean {
  const title = plain(a.title);
  return COURSE.test(title) && (a.categorySlug === 'buceo' || DIVING.test(title));
}

// Buceo con tanque, no «parada para mergulho» de un paseo (que es nadar) ni snorkel.
const TANK = /\b(batismo|bautismo|bautizo|fun ?dive|scuba|cilindro|buceo|mergulho (autonomo|noturno|certificado))\b/;

/** ¿Es buceo con tanque? Entonces el contacto previo es obligatorio: el operador no lo puede apagar. */
export function isDiving(a: { title: string; categorySlug?: string | null }): boolean {
  const title = plain(a.title);
  return TANK.test(title) || (a.categorySlug === 'buceo' && !/snorkel/.test(title));
}
