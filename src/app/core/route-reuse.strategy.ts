import { ActivatedRouteSnapshot, BaseRouteReuseStrategy } from '@angular/router';

/**
 * Une page n'est réutilisée que pour les mêmes paramètres : la fiche patient et la consultation
 * lisent leur identifiant à l'ouverture, donc passer d'un patient à un autre (recherche, lien)
 * doit recréer la page. Un changement de paramètre de requête (?onglet=…) la garde.
 */
export class SameParamsRouteReuseStrategy extends BaseRouteReuseStrategy {
  override shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return future.routeConfig === curr.routeConfig && JSON.stringify(future.params) === JSON.stringify(curr.params);
  }
}
