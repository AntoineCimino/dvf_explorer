/**
 * The row of a sale and its pin on the map light up together. Done on the elements themselves:
 * rendering a hundred rows again for each mouse move would make the list stutter.
 */
export function hoverSale(key: string | null) {
  for (const element of document.querySelectorAll(".is-hover")) element.classList.remove("is-hover");
  if (!key) return;
  for (const element of document.querySelectorAll(`[data-sale="${CSS.escape(key)}"]`)) element.classList.add("is-hover");
}
