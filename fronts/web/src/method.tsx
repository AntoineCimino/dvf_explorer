/** "Méthode et limites": what the figures mean, and what the source does not say. */
import type { ReactNode } from "react";
import { count, share } from "./format.ts";
import { Icon } from "./icons.tsx";
import { Sheet } from "./ui.tsx";

const DVF = "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres";
const GEO = "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees";

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return <a className="link" href={href} target="_blank" rel="noreferrer">{children}<Icon name="external-link" size={14} className="ml-1 inline align-[-0.125em]" /><span className="sr-only"> (nouvel onglet)</span></a>;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return <section className="mt-6 first:mt-0"><h3 className="mb-1.5 text-md">{title}</h3><div className="space-y-2 text-ink-2">{children}</div></section>;
}

export function Method({ open, onClose, wide, years, published, since, coverage }: {
  open: boolean;
  onClose: () => void;
  wide: boolean;
  years: string; // "2014 à 2026"
  published: string; // Day of the last publication, or an empty text.
  since: string; // "juillet 2021": first month with positions.
  coverage: { matched: number; total: number; rate: number; period: string } | null;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Méthode et limites" full={!wide}>
      <Part title="D’où viennent les données">
        <p>
          Des « Demandes de valeurs foncières » (DVF), le fichier des ventes immobilières publié deux fois par an par la
          direction générale des Finances publiques : <Outside href={DVF}>DVF sur data.gouv.fr</Outside>. Les positions sur la carte
          viennent de la version localisée préparée par Etalab : <Outside href={GEO}>DVF géolocalisées</Outside>. Les deux sont
          diffusés sous Licence Ouverte 2.0.
        </p>
        <p>Ce site couvre les années {years || "publiées"}{published ? ` ; dernière mise à jour le ${published}` : ""}.</p>
      </Part>
      <Part title="Comment une vente est reconstituée">
        <p>
          DVF publie une ligne par bien, par parcelle et par nature de terrain, en répétant chaque fois le prix total, sans
          numéro de vente. Le site réunit les lignes qui ont la même date, la même nature, le même prix et la même commune.
        </p>
        <p>
          Vérifié sur l’année 2024 : moins de 1 % des ventes affichées réunissent à tort deux ventes distinctes, et environ 1 %
          des ventes sont coupées en deux parce qu’elles portent sur plusieurs communes.
        </p>
      </Part>
      <Part title="Le prix au m²">
        <p>
          Il n’est calculé que lorsque la vente porte sur un seul logement ou un seul local : avec plusieurs biens, on ne sait
          pas répartir le prix. La surface est la surface bâtie déclarée, pas la surface Carrez.
        </p>
        <p>
          Le prix couvre tout ce qui a été vendu ensemble : cave, parking, jardin, terrain. Le prix au m² d’une maison avec un
          grand terrain est donc plus élevé que celui de la maison seule.
        </p>
        <p>
          Les prix médians par type de bien laissent de côté les échanges et les expropriations, dont le prix n’est pas un prix
          de marché, sauf si vous filtrez sur l’une de ces natures.
        </p>
      </Part>
      <Part title="Les ventes d’une même parcelle, d’un même bien">
        <p>
          Dans le détail d’une vente, « Sur la même parcelle » liste les autres ventes qui ont une ligne sur sa parcelle, sur
          toutes les années publiées et sans tenir compte des filtres. Une vente qui porte sur plusieurs parcelles est
          rattachée à celle qui porte un bâtiment, sinon à la première dans l’ordre du cadastre.
        </p>
        <p>
          DVF ne donne pas d’identifiant aux biens. Le site reconnaît un bien vendu plusieurs fois quand les ventes portent
          exactement sur les mêmes lots des mêmes parcelles ou, sans lots, sur les mêmes parcelles avec un seul logement ou
          local, du même type et de la même surface. Il affiche alors l’écart entre deux prix publiés et le temps écoulé,
          jamais un taux par an.
        </p>
        <p>
          Toute vente dont le prix est publié entre dans cette comparaison, même à un euro. Un échange ou une expropriation
          n’a pourtant pas un prix de marché, et un lot vendu sur plan (VEFA) pouvait être un autre bien avant le chantier :
          la nature d’une telle vente est écrite à côté de l’évolution qui en part. Entre deux ventes du même jour, DVF ne dit pas laquelle est la
          première : le site donne leur écart, calculé depuis le prix le plus bas, sans dire hausse ou baisse. Au-delà de cinq lots, DVF ne publie que les cinq
          premiers : le bien est reconnu à ces cinq lots et au nombre total de lots.
        </p>
        <p>
          DVF ne dit pas si des travaux ont été faits entre deux ventes, si une vente ne portait que sur une part du bien, ni
          si les lots d’un immeuble ont été renumérotés : une évolution compare deux prix, elle ne mesure pas une plus-value.
        </p>
      </Part>
      <Part title="Les ventes d’une adresse">
        <p>
          Autour d’une adresse, « À cette adresse » réunit les ventes publiées avec le même numéro, le même indice de
          répétition (bis, ter) et le même nom de voie, dans la même commune. DVF abrège les noms de voie (« MAL » pour
          maréchal) et les coupe à 26 caractères : le site en tient compte.
        </p>
        <p>
          Quand DVF écrit la voie autrement, une vente est retenue si elle porte ce numéro sur une parcelle située à moins de
          100 m de l’adresse, dans une voie dont le nom finit par le même mot. Une vente publiée sans numéro, ou sous une
          adresse différente, n’y figure pas.
        </p>
      </Part>
      <Part title="Ce que DVF ne dit pas">
        <p>
          Ni l’étage, ni l’état du bien, ni son année de construction, ni son diagnostic énergétique, ni la présence d’un
          balcon ou d’un ascenseur. Deux biens vendus au même prix au m² peuvent être très différents : ces chiffres situent un
          marché, ils n’estiment pas un bien.
        </p>
        <p>Seuls les cinq premiers lots d’une vente sont publiés ; au-delà, la surface Carrez affichée peut être incomplète.</p>
      </Part>
      <Part title="Territoires et périodes absents">
        <p>
          Le Bas-Rhin, le Haut-Rhin, la Moselle et Mayotte ne figurent pas dans DVF : les ventes y sont enregistrées
          autrement.
        </p>
        <p>
          Une vente met plusieurs mois à être publiée. Les derniers mois de la période la plus récente sont donc incomplets, et
          leurs chiffres changent à chaque mise à jour.
        </p>
      </Part>
      <Part title="La carte et les distances">
        <p>
          Un repère indique la parcelle cadastrale, pas l’entrée du bien. Les distances sont mesurées jusqu’à la parcelle et
          arrondies à 10 m.{since ? ` Ce site ne dispose des positions que depuis ${since}. Une parcelle ne change pas de place : une vente plus ancienne est donc placée sur la carte quand sa parcelle a été vendue depuis, et s’affiche sinon dans la liste seulement.` : ""}
        </p>
        {since && <p>Autour d’une adresse, la recherche par distance suit la même règle : avant {since}, une vente n’est trouvée que si sa parcelle a été vendue depuis. Les ventes de l’adresse elle-même sont trouvées par son texte, quelle que soit leur date.</p>}
        <p>La recherche autour d’une adresse ne sort pas du département de cette adresse : près de sa limite, les ventes du département voisin ne sont pas affichées.</p>
        {coverage && <p>Pour {coverage.period}, {share(coverage.rate)} des lignes publiées ont une position ({count(coverage.matched)} sur {count(coverage.total)}).</p>}
      </Part>
      <Part title="Vie privée">
        <p>
          DVF ne contient aucun nom. Ses conditions de réutilisation interdisent de chercher à identifier des personnes et de
          laisser les moteurs de recherche indexer les ventes : ce site n’est pas indexé.
        </p>
        <p>
          Les filtres et les calculs s’exécutent dans votre navigateur. Deux services extérieurs sont appelés : la Géoplateforme
          de l’IGN, pour situer une adresse que vous saisissez, et OpenStreetMap, pour le fond de carte.
        </p>
      </Part>
    </Sheet>
  );
}
