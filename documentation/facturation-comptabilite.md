# Facturation et comptabilite

## Numerotation des factures

La numerotation est attribuee par le SERVEUR, de facon sequentielle, continue et
sans trou (exigence comptable). Elle n'est plus generee cote navigateur.

- Modules : `server/lib/billing.mjs` (numerotation) et `office-settings.mjs`
  (formats).
- Une table `invoice_number_sequences (office_id, period_key, last_value)` tient
  le compteur par cabinet et par periode. Elle est creee et amorcee depuis les
  factures existantes par une migration versionnee (voir migrations.md).
- A la creation (`POST /api/billing/invoices`), le numero est attribue dans la
  transaction, via `allocateNextInvoiceNumber`. Le prochain compteur est le
  maximum entre la valeur enregistree et le plus grand suffixe deja present
  (numeros importes inclus), plus un : impossible d'entrer en collision.
- Le numero envoye par le client est ignore ; le serveur renvoie le numero
  attribue.
- Formats supportes (prefixe + largeur), via `buildInvoiceNumberParts` :
  `AAAA-XXXXXX`, `AAAAMM-XXXXXX`, `AAAAMMJJ-XXXXXX`, et les variantes a
  reinitialisation mensuelle/annuelle.

Cote frontend, l'ordre a ete inverse : la facture est creee d'abord (le serveur
attribue le numero), puis le PDF est construit avec ce numero. La piece et
l'enregistrement comptable portent donc le meme numero. Trois ecrans concernes :
fiche patient, espace consultation, assistant de creation patient.

## PDF de la facture

`src/app/core/pdf-builder.service.ts`, `buildConsultationInvoicePdf` : emplacements et
mentions repris des factures WebOsteo, style propre a OsteoSoft (bandeau arrondi, total en pastille), cotes en points sur une page A4.

- Cabinet de la facture : nom, adresse, e-mail, site, devise, logo (en haut a droite).
- Praticien de la facture (`issuer`, renvoye par `POST` et `GET /api/billing/invoices`) :
  nom, titre, SIRET, RPPS, APE, ADELI et signature. C'est celui de la consultation, pas la
  personne connectee. Sans compte (praticien parti, reprise de WebOsteo), seul le nom ecrit
  dans la consultation est imprime ; la personne connectee ne sert que si ce nom manque aussi.
- Couleur du cabinet (`offices.invoice_color`, vide = jamais choisie, bleu d'OsteoSoft ; `gris` = noir et gris) : nom du cabinet, en-tete du
  tableau et lignes de total. Contraste garde par `invoiceColors`.
  Couleurs pretes et couleur libre : `ColorFieldComponent`.
- Lignes securite sociale et mutuelle vides : selon le reglage du cabinet.
- Detail HT et TVA : seulement si un taux de TVA est applique.
- Un PDF deja enregistre dans le dossier du patient n'est jamais refait.

## Immutabilite

Aucune route ne modifie une facture emise (seuls les paiements sont modifiables).
L'annulation est conservatrice : la facture passe au statut `annulee`, elle n'est
pas supprimee, et ses paiements sont retires. Le numero n'est jamais reattribue,
la sequence continue sans trou.

Les paiements retires sont recopies dans le journal d'audit (action `CANCEL`,
dans la meme transaction) : date, montant, mode, numero de cheque, reference. Le nom de
la banque, chiffre dans la facture, n'y est pas recopie. La seance redevient
« a facturer » (accueil et filtre « impaye » des patients).

Une seance n'a qu'une facture en cours : une seconde demande est refusee (409
`CONSULTATION_ALREADY_INVOICED`) tant que la premiere n'est pas annulee.

## Livre de recettes (micro-BNC)

Journal chronologique des recettes ENCAISSEES, tenu en tresorerie.

- Module : `server/lib/accounting.mjs`, `getRecettesJournal`.
- Une ligne par encaissement, datee par la date de paiement (pas par la date
  d'emission de la facture). Source : `invoice_payments` jointes aux factures et
  patients. Une facture annulee a ses paiements supprimes, donc elle est
  naturellement absente du livre. Meme regle a l'import WebOsteo : une facture
  annulee y reste marquee « payee », elle est reprise annulee et sans reglement.
- Route : `GET /api/billing/recettes` (format `json` pour l'affichage, `csv` pour
  le livre telechargeable avec ligne de total ; export csv reserve au droit
  `export-billing`). Colonnes : date d'encaissement, client, numero de facture,
  mode de reglement, montant, devise.

## Registre des operations (comptabilite generale)

Distinct du livre de recettes. `getBillingOperationsData` agrege factures,
depenses et depots sur une periode, date a l'emission (comptabilite
d'engagement), avec debits et credits. Sert aux ecrans de comptabilite, aux
apercus, previsions et alertes, et a l'export `GET /api/billing/export`.

Chiffres affiches : ceux du praticien connecte (`resolveOwnerScope`). Le responsable
(droit `update-office-settings` sur les cabinets demandes, ou super administrateur) et
un compte qui ne consulte pas peuvent passer `userId=<id>` ou `userId=all` ; les autres
recoivent un 403. Une facture sans praticien n'apparait que dans `userId=all`.

## Retrocession

- Taux habituel et beneficiaire : `users.retrocession_percent` et
  `users.retrocession_user_id`, regles dans Mon profil ou dans la fiche utilisateur.
  Le beneficiaire est un praticien du meme cabinet. Un nom importe sans compte reste
  dans `retrocession_recipient` et est relie par nom s'il ne designe qu'un seul compte.
- A la facturation, le taux est copie dans `accounting_operation_meta` : le changer
  ensuite ne touche pas les factures deja emises.
- Exception : `PUT /api/billing/invoices/:id/retrocession` (`percent`, `userId`).
- « Pas de retrocession » sur une consultation : `retrocession_waived_at` et `retrocession_waived_by`
  (`server/lib/retrocession.mjs`). Le taux et le beneficiaire restent ecrits, le beneficiaire voit qui l'a
  retiree et quand, et le choix peut etre annule.
- Resultat = recettes patients - a reverser + recu - depenses, compte des la
  facturation. Le badge du menu et l'accueil suivent la meme regle, sans les depenses.
- Le livre de recettes reste celui du cabinet entier, sans retrocession.

## Pointage

`PUT /api/billing/operations/:id/pointage` (`pointed`) enregistre la date dans
`accounting_operation_meta.pointed_at`. Simple repere du praticien : aucun montant n'en
depend.

A l'ecran, une consultation porte son heure de passage (`consultationAt`, lue dans
`consultations.started_at`), pas l'heure de la facture, et le tri suit cette heure. La
periode et l'export restent a la date de la facture : une seance facturee un autre jour
affiche « facturee le ». Sans seance rattachee, seule la date de la facture s'affiche.

Les seances sans facture (gratuites, ou pas encore facturees) arrivent a part, dans
`unbilledConsultations`, a la date de la seance : visibles dans « Toutes », jamais
comptees dans les totaux, le pointage ou les exports. Deux reglages du compte
s'appliquent : `include_free_consultations` et `show_consultation_hour`.
