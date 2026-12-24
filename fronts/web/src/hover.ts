/**
 * The row of a sale and the pin of its parcel light up together. Done on the elements themselves:
 * rendering a hundred rows again for each mouse move would make the list stutter.
 */
function light(selector: string | null) {
  for (const element of document.querySelectorAll(".is-hover")) element.classList.remove("is-hover");
  if (!selector) return;
  for (const element of document.querySelectorAll(selector)) element.classList.add("is-hover");
}

/** A row is under the pointer: the row, and the pin of the parcel where the sale is placed. */
export function hoverSale(key: string | null, parcel: string | null = null) {
  light(key && `[data-sale="${CSS.escape(key)}"]${parcel ? `, .pin[data-parcel="${CSS.escape(parcel)}"]` : ""}`);
}

/** A pin is under the pointer: the pin, and every row of a sale placed on its parcel. */
export function hoverParcel(parcel: string | null) {
  light(parcel && `[data-parcel="${CSS.escape(parcel)}"]`);
}
