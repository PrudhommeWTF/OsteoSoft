export type HelpActionGuide = {
  title: string;
  manipulations: readonly string[];
  useCases: readonly string[];
};

export type HelpScreenGuide = {
  slug: string;
  title: string;
  appRoute: string;
  screenshot: string;
  summary: string;
  actions: readonly HelpActionGuide[];
};

export const HELP_GUIDES: readonly HelpScreenGuide[] = [
  {
    slug: 'accueil',
    title: 'Accueil',
    appRoute: '/accueil',
    screenshot: '/help/accueil.png',
    summary: 'La page qui s’ouvre après la connexion\u00a0: vos rendez-vous du jour, les paiements en attente et quelques chiffres.',
    actions: [
      {
        title: 'Commencer la consultation d’un patient du jour',
        manipulations: [
          'Dans le menu, groupe «\u00a0Mon activité\u00a0», cliquez sur Accueil.',
          'Dans «\u00a0Agenda du jour\u00a0», repérez le rendez-vous du patient.',
          'Cliquez sur «\u00a0Commencer\u00a0»\u00a0: l’écran de consultation s’ouvre.',
          'Une fois la consultation enregistrée, le bouton devient «\u00a0Voir la consultation\u00a0».'
        ],
        useCases: [
          'Démarrer la séance d’un patient sans chercher sa fiche.',
          'Relire une consultation faite plus tôt dans la journée.',
          'Voir d’un coup d’œil ce qu’il reste à faire aujourd’hui.'
        ]
      },
      {
        title: 'Composer ma page d’accueil',
        manipulations: [
          'Cliquez sur «\u00a0Personnaliser\u00a0», à droite de votre prénom. Les quatre cases du haut ne changent pas.',
          'Dans la «\u00a0Banque de widgets\u00a0», cliquez sur «\u00a0Ajouter\u00a0». Vos graphiques des statistiques y sont aussi.',
          'Rangez les étiquettes en les glissant, ou avec leurs boutons\u00a0: monter, descendre, changer de colonne, retirer.',
          'Cliquez sur «\u00a0Enregistrer\u00a0». Pour repartir de zéro\u00a0: «\u00a0Disposition d’origine\u00a0», puis «\u00a0Enregistrer\u00a0».'
        ],
        useCases: [
          'Garder sous les yeux ce que vous regardez chaque matin.',
          'Retrouver les patients à recontacter après une absence.',
          'Avoir votre propre page, sans changer celle de vos collègues.'
        ]
      },
      {
        title: 'Lire les chiffres et les paiements en attente',
        manipulations: [
          'En haut de page, lisez les quatre chiffres\u00a0: consultations du jour, rendez-vous des 7 prochains jours, patients actifs, encaissé ce mois.',
          'Dans «\u00a0Paiements en attente\u00a0», cliquez sur une ligne pour ouvrir la fiche du patient concerné.',
          'S’il n’y a aucun rendez-vous aujourd’hui, cliquez sur «\u00a0Prendre un rendez-vous\u00a0».',
          'Cliquez sur «\u00a0Voir la semaine\u00a0» pour ouvrir l’agenda.'
        ],
        useCases: [
          'Savoir quels patients n’ont pas encore réglé.',
          'Suivre votre activité du mois sans ouvrir les statistiques.',
          'Préparer votre journée le matin.'
        ]
      }
    ]
  },
  {
    slug: 'agenda',
    title: 'Agenda',
    appRoute: '/agenda',
    screenshot: '/help/agenda.png',
    summary: 'Vos rendez-vous, jour par jour ou semaine par semaine. C’est ici que vous prenez, déplacez et annulez les rendez-vous.',
    actions: [
      {
        title: 'Prendre un rendez-vous',
        manipulations: [
          'Cliquez sur «\u00a0Nouveau rendez-vous\u00a0» (ou directement sur un horaire libre de l’agenda).',
          'Choisissez «\u00a0Avec un patient\u00a0». Pour un congé, une réunion ou un déjeuner, choisissez «\u00a0Créneau personnel\u00a0».',
          '1 · Pour qui\u00a0? Tapez le nom du patient et cliquez dessus. S’il est nouveau, cliquez sur «\u00a0C’est un nouveau patient\u00a0»\u00a0: le nom et le prénom suffisent.',
          '2 · Quand\u00a0? La date du jour est déjà proposée. Cliquez sur un horaire de la journée\u00a0: les horaires barrés sont déjà pris.',
          '3 · Motif\u00a0: facultatif, par exemple «\u00a0mal de dos\u00a0».',
          'Cliquez sur «\u00a0Créer le rendez-vous\u00a0». Il n’y a pas de durée à saisir\u00a0: la durée d’une séance se règle une fois pour toutes dans Paramètres, onglet «\u00a0Cabinet\u00a0».'
        ],
        useCases: [
          'Un patient appelle pour prendre rendez-vous.',
          'Réserver un horaire pour une personne qui n’a pas encore de fiche.',
          'Bloquer un horaire pour un congé ou une réunion.'
        ]
      },
      {
        title: 'Trouver le premier créneau libre',
        manipulations: [
          'Cliquez sur «\u00a0Trouver un créneau\u00a0»\u00a0: les 5 prochains créneaux libres s’affichent. «\u00a0Créneaux suivants\u00a0» en montre d’autres.',
          'Pour affiner, ouvrez «\u00a0Filtres\u00a0»\u00a0: date de départ, jours de la semaine, matin, après-midi ou soir, et tous vos agendas visibles si le cabinet en a plusieurs.',
          'Cliquez sur un créneau\u00a0: la fenêtre «\u00a0Nouveau rendez-vous\u00a0» s’ouvre déjà remplie. Rien n’est créé tant que vous n’avez pas validé.',
          'Le même bouton se trouve dans la fenêtre «\u00a0Nouveau rendez-vous\u00a0»\u00a0: le patient et le motif déjà saisis sont conservés.',
          'Si quelqu’un prend le créneau avant vous, OsteoSoft vous prévient et propose le suivant.',
          'La recherche suit les horaires d’ouverture du cabinet et s’arrête à 6 mois. Une séance n’est proposée que si elle tient en entier avant la pause ou la fermeture.',
          'Pas de bouton\u00a0? Le cabinet prend ses rendez-vous sur Doctolib, et OsteoSoft ne les connaît pas tous. Ce choix se règle dans Paramètres, onglet «\u00a0Cabinet\u00a0», ligne «\u00a0Prise de rendez-vous\u00a0».'
        ],
        useCases: [
          'Un patient demande «\u00a0quand pouvez-vous me prendre\u00a0?\u00a0».',
          'Trouver une place un mercredi après-midi.'
        ]
      },
      {
        title: 'Répéter un rendez-vous ou une absence',
        manipulations: [
          'Dans la fenêtre «\u00a0Nouveau rendez-vous\u00a0», choisissez le patient (ou «\u00a0Créneau personnel\u00a0»), la date et l’heure du premier.',
          'Cochez «\u00a0Répéter\u00a0», puis choisissez la fréquence (de toutes les semaines à toutes les 12 semaines) et la fin\u00a0: un nombre de fois, ou une date. Un an et 52 rendez-vous au plus.',
          'Cliquez sur «\u00a0Voir les dates\u00a0». Les dates déjà occupées ou sur un jour de fermeture sont signalées et décochées\u00a0: recochez-les si vous le voulez.',
          'Cliquez sur «\u00a0Créer … rendez-vous\u00a0». Tout est créé d’un coup, ou rien si un créneau vient d’être pris\u00a0: les dates sont alors mises à jour.',
          'Pour une absence de plusieurs créneaux, chaque créneau compte pour un rendez-vous dans la limite de 52.'
        ],
        useCases: [
          'Un patient vient tous les quinze jours pendant trois mois.',
          'Bloquer chaque mercredi après-midi.'
        ]
      },
      {
        title: 'Modifier ou supprimer un créneau personnel',
        manipulations: [
          'Cliquez sur le créneau dans l’agenda. Un créneau personnel ne s’annule pas\u00a0: il se modifie ou se supprime.',
          '«\u00a0Modifier\u00a0»\u00a0: changez l’intitulé, la date, le début ou la fin. Une absence de plusieurs créneaux se modifie d’un bloc.',
          'Un rendez-vous déjà pris sur la nouvelle plage est signalé avant l’enregistrement. Il est toujours gardé\u00a0: l’absence se place autour.',
          '«\u00a0Supprimer\u00a0»\u00a0: le créneau disparaît pour de bon, sans motif à donner. Pour une absence, choisissez ce créneau ou toute l’absence. Il faut le droit «\u00a0Supprimer un rendez-vous\u00a0».',
          'Si le créneau se répète, vous pouvez aussi supprimer les suivants, ou toute la répétition à venir.'
        ],
        useCases: [
          'Rentrer plus tôt que prévu et rouvrir l’après-midi.',
          'Une réunion est annulée\u00a0: libérer l’horaire.'
        ]
      },
      {
        title: 'Déplacer ou annuler un rendez-vous',
        manipulations: [
          'Cliquez sur le rendez-vous dans l’agenda.',
          'Pour le déplacer\u00a0: cliquez sur «\u00a0Reprogrammer\u00a0», choisissez la nouvelle date et la nouvelle heure, puis «\u00a0Confirmer le report\u00a0».',
          'Pour l’annuler\u00a0: cliquez sur «\u00a0Annuler le rendez-vous\u00a0», indiquez le motif, puis confirmez.',
          'Un rendez-vous répété porte deux flèches en boucle. Choisissez alors «\u00a0Ce rendez-vous\u00a0», «\u00a0Celui-ci et les suivants\u00a0» ou «\u00a0Tous ceux à venir\u00a0». Les rendez-vous passés, terminés, annulés ou liés à une consultation ne changent jamais.',
          'Pour ouvrir le dossier du patient\u00a0: cliquez sur «\u00a0Voir la fiche\u00a0».'
        ],
        useCases: [
          'Un patient demande à changer d’horaire.',
          'Un patient prévient qu’il ne viendra pas.',
          'Relire la fiche d’un patient avant son arrivée.'
        ]
      },
      {
        title: 'Noter une absence ou un retard',
        manipulations: [
          'À partir du jour du rendez-vous, cliquez dessus dans l’agenda, puis choisissez sous «\u00a0Présence\u00a0»\u00a0: «\u00a0Venu\u00a0», «\u00a0Venu en retard\u00a0», «\u00a0Absent\u00a0» ou «\u00a0Absent excusé\u00a0». C’est enregistré tout de suite.',
          '«\u00a0Absent excusé\u00a0»\u00a0: le patient a prévenu trop tard, ou s’est justifié après. S’il a prévenu à temps, annulez plutôt le rendez-vous.',
          'Une erreur\u00a0? Cliquez sur une autre valeur, ou sur «\u00a0Effacer la présence notée\u00a0».',
          'Un rendez-vous qui a sa consultation est terminé sans rien faire. Vous pouvez y ajouter le retard, mais pas une absence. Si vous l’aviez noté absent avant de le recevoir, l’absence n’est plus comptée.',
          'Pour un rendez-vous répété, la présence ne concerne que le rendez-vous ouvert.',
          'Les absences et les retards, avec leurs dates, sont sur la fiche du patient. Les rendez-vous annulés y sont aussi, avec leur provenance\u00a0: Doctolib, ou la personne qui a annulé dans OsteoSoft. Dans la liste des patients, les filtres «\u00a0Situations\u00a0» retrouvent ceux qui ont manqué un rendez-vous, avec ou sans excuse notée.'
        ],
        useCases: [
          'Un patient n’est pas venu et n’a pas prévenu.',
          'Un patient appelle le lendemain pour s’excuser\u00a0: passez «\u00a0Absent\u00a0» à «\u00a0Absent excusé\u00a0».',
          'Vérifier si un patient arrive souvent en retard.'
        ]
      },
      {
        title: 'Reprendre l’agenda Doctolib en une fois',
        manipulations: [
          'Il faut l’extension Doctolib (Paramètres, onglet «\u00a0Connexions\u00a0»). Dans Doctolib Pro, affichez la journée, la semaine ou le mois voulu, puis cliquez sur «\u00a0Mettre à jour OsteoSoft\u00a0».',
          'La première fois, affichez un seul agenda Doctolib, le vôtre, et choisissez l’agenda OsteoSoft correspondant. Ce choix se retire dans les réglages de l’extension.',
          'Lisez le résumé\u00a0: rendez-vous à créer, déplacés, annulés, déjà à jour, à vérifier. Vérifiez que la période est la bonne. Rien n’est écrit tant que vous n’avez pas cliqué sur «\u00a0Confirmer\u00a0».',
          'Un patient est reconnu par son nom, son prénom et sa date de naissance. Inconnu, sa fiche est créée, avec un consentement non signé. En cas de doute, rien n’est créé et le cas est «\u00a0à vérifier\u00a0».',
          'Né un 1er du mois\u00a0: Doctolib donne parfois cette date quand il ne connaît que le mois ou l’année. Si la fiche porte la même date, elle est reconnue. Si elle porte une autre date de la même année, le cas est «\u00a0à vérifier\u00a0»\u00a0: comparez, puis corrigez la fiche ou Doctolib.',
          'Une fiche existante n’est jamais modifiée. Un rendez-vous créé dans OsteoSoft, terminé, ou lié à une consultation ou une facture n’est ni déplacé ni annulé.',
          'Une séance déjà faite dans OsteoSoft est reconnue même si elle n’a pas commencé à l’heure prévue\u00a0: même patient, même jour. Elle garde son heure et n’est pas créée une deuxième fois.',
          'Un rendez-vous qui n’est plus dans Doctolib est signalé, jamais annulé tout seul.',
          'Vos absences Doctolib deviennent des créneaux personnels, avec leur note comme titre. Déplacées ou supprimées dans Doctolib, elles le sont aussi dans OsteoSoft à la mise à jour suivante. Un rendez-vous pris pendant une absence est gardé et signalé.',
          'Pour que l’équipe ne lise pas ces notes\u00a0: Paramètres, onglet «\u00a0Cabinet\u00a0», ligne «\u00a0Prise de rendez-vous\u00a0», «\u00a0Masquer la note des absences Doctolib\u00a0».',
          'Vous pouvez recommencer autant de fois que vous voulez\u00a0: rien n’est créé en double, et rien n’est écrit dans Doctolib.',
          'Message «\u00a0Rechargez la page\u00a0»\u00a0: l’agenda affiché date de plus de 10 minutes ou n’a pas été lu. Rechargez Doctolib, puis cliquez à nouveau.'
        ],
        useCases: [
          'Préparer la semaine sans recopier les rendez-vous.',
          'Reprendre les déplacements et annulations faits par les patients sur Doctolib.'
        ]
      },
      {
        title: 'Changer la période affichée',
        manipulations: [
          'Choisissez la vue\u00a0: Jour, 3 jours, Semaine ou Mois. Dans les trois premières, la journée entière tient dans la fenêtre\u00a0: la hauteur des lignes s’y adapte.',
          'Utilisez les flèches pour avancer ou reculer.',
          'Cliquez sur «\u00a0Aujourd’hui\u00a0» pour revenir à la date du jour.'
        ],
        useCases: [
          'Chercher un horaire libre la semaine prochaine.',
          'Voir si le mois est chargé.',
          'Revenir rapidement à la journée en cours.'
        ]
      },
      {
        title: 'Voir mon agenda sur mon téléphone',
        manipulations: [
          'Cliquez sur «\u00a0Sur mon téléphone\u00a0». Seuls vos horaires partent, avec le titre «\u00a0Rendez-vous\u00a0» ou «\u00a0Indisponible\u00a0»\u00a0: jamais le nom du patient ni le motif.',
          'Pour une copie du moment\u00a0: «\u00a0Télécharger mon agenda\u00a0», puis ouvrez le fichier sur le téléphone. Ce fichier ne se met pas à jour.',
          'Pour un agenda qui se met à jour seul\u00a0: tapez votre mot de passe, cliquez sur «\u00a0Créer mon lien\u00a0», puis «\u00a0Copier le lien\u00a0». Il n’est affiché qu’une fois.',
          'Sur iPhone\u00a0: ouvrez l’app Calendrier, touchez «\u00a0Calendriers\u00a0» en bas, puis «\u00a0Ajouter un calendrier\u00a0» et «\u00a0Ajouter un abonnement\u00a0». Collez le lien et validez.',
          'Sur Google Agenda\u00a0: depuis un ordinateur, ouvrez calendar.google.com. À côté de «\u00a0Autres agendas\u00a0», cliquez sur «\u00a0+\u00a0», puis «\u00a0À partir de l’URL\u00a0». Collez le lien et ajoutez l’agenda\u00a0: il apparaît ensuite sur votre téléphone Android.',
          'C’est le téléphone ou Google qui choisit quand relire le lien\u00a0: souvent plusieurs heures, parfois une journée. Pour un changement de dernière minute, regardez OsteoSoft.',
          'L’adresse d’OsteoSoft doit être joignable par le téléphone. Google Agenda lit le lien depuis Internet\u00a0: il ne marche pas si OsteoSoft n’est accessible qu’au cabinet.',
          'Téléphone perdu ou lien partagé par erreur\u00a0: cliquez sur «\u00a0Supprimer le lien\u00a0», ou créez-en un nouveau, l’ancien cesse aussitôt de marcher. Changer de mot de passe supprime aussi le lien.'
        ],
        useCases: [
          'Voir vos rendez-vous à côté de votre agenda personnel.',
          'Vérifier vos horaires du lendemain sans ouvrir OsteoSoft.',
          'Montrer à vos proches quand vous êtes pris, sans rien dire des patients.'
        ]
      }
    ]
  },
  {
    slug: 'patients',
    title: 'Patients',
    appRoute: '/patients',
    screenshot: '/help/patients.png',
    summary: 'La liste de tous vos patients. Cherchez un patient pour ouvrir sa fiche, ou créez une nouvelle fiche.',
    actions: [
      {
        title: 'Retrouver un patient',
        manipulations: [
          'Dans le menu, cliquez sur Patients.',
          'Tapez son nom ou son prénom dans le champ «\u00a0Rechercher par nom ou prénom\u00a0».',
          'Cliquez sur la ligne du patient\u00a0: sa fiche s’ouvre.',
          'Si la liste est longue, utilisez les flèches «\u00a0Page précédente\u00a0» et «\u00a0Page suivante\u00a0» en bas.'
        ],
        useCases: [
          'Ouvrir la fiche d’un patient qui arrive au cabinet.',
          'Vérifier si un patient a déjà une fiche avant d’en créer une.',
          'Retrouver un numéro de téléphone.'
        ]
      },
      {
        title: 'Créer la fiche d’un nouveau patient',
        manipulations: [
          'Cliquez sur «\u00a0Nouveau patient\u00a0».',
          'Étape 1, Identité\u00a0: c’est la seule étape obligatoire. Remplissez les champs marqués d’une étoile.',
          'Les étapes Coordonnées, Autres infos et Antécédents sont facultatives. Cliquez sur «\u00a0Continuer\u00a0» pour passer à la suivante, ou directement sur le nom d’une étape.',
          'À tout moment, cliquez sur «\u00a0Enregistrer la fiche\u00a0»\u00a0: vous pourrez compléter le reste plus tard.',
          'À la dernière étape, «\u00a0Enregistrer et commencer la consultation\u00a0» crée la fiche et ouvre tout de suite la consultation.',
          'Après l’enregistrement, la fiche du patient s’affiche avec deux propositions\u00a0: «\u00a0Commencer la consultation\u00a0» ou «\u00a0Prendre rendez-vous\u00a0».'
        ],
        useCases: [
          'Un nouveau patient se présente au cabinet.',
          'Créer rapidement une fiche pendant un appel, et la compléter le jour de la visite.',
          'Noter les antécédents d’un patient dès sa première venue.'
        ]
      }
    ]
  },
  {
    slug: 'fiche-patient',
    title: 'Fiche patient',
    appRoute: '/patients/:id',
    screenshot: '/help/fiche-patient.png',
    summary: 'Tout ce qui concerne un patient\u00a0: ses coordonnées, ses consultations, ses antécédents, son suivi corporel et ses factures.',
    actions: [
      {
        title: 'Utiliser les boutons en haut de la fiche',
        manipulations: [
          '«\u00a0Nouvelle consultation\u00a0»\u00a0: ouvre l’écran de consultation pour ce patient.',
          '«\u00a0Prendre rendez-vous\u00a0»\u00a0: ouvre l’agenda avec ce patient déjà choisi.',
          '«\u00a0Courrier\u00a0»\u00a0: ouvre un nouveau courrier dans la consultation la plus récente du patient. Le bouton apparaît après la première consultation.',
          '«\u00a0Historique\u00a0»\u00a0: montre les modifications apportées à la fiche.',
          '«\u00a0Modifier la fiche\u00a0»\u00a0: permet de corriger les coordonnées et les informations, puis d’enregistrer.',
          'Le crayon à côté d’une information la corrige sur place, sans ouvrir toute la fiche\u00a0: modifiez, puis «\u00a0Enregistrer\u00a0». Les boutons «\u00a0+\u00a0» ajoutent une information qui manque.',
          '«\u00a0Tous les patients\u00a0», en haut à gauche, ramène à la liste des patients.'
        ],
        useCases: [
          'Le patient a changé de téléphone ou d’adresse.',
          'Fixer le prochain rendez-vous à la fin de la séance.',
          'Écrire au médecin traitant du patient.'
        ]
      },
      {
        title: 'Faire une consultation',
        manipulations: [
          'Cliquez sur «\u00a0Nouvelle consultation\u00a0» (ou sur «\u00a0Commencer\u00a0» depuis l’Accueil).',
          'Remplissez ce qui vous est utile\u00a0: motif, examen, schéma dysfonctionnel, techniques réalisées, remarques. Tout est facultatif.',
          'À côté de la mise en forme de chaque champ, le bouton qui porte la date de la séance précédente ajoute le texte de cette séance à la suite du vôtre. Ctrl+Z (ou Cmd+Z sur Mac) annule l’ajout.',
          'Dans «\u00a0Douleur ressentie\u00a0», notez la douleur de 0 (aucune) à 10 (maximale) «\u00a0Avant la séance\u00a0» puis «\u00a0Après la séance\u00a0».',
          'Votre saisie est gardée automatiquement en brouillon\u00a0: si la page se ferme par erreur, vous la retrouverez.',
          'En bas de l’écran\u00a0: «\u00a0Enregistrer et continuer\u00a0» enregistre sans quitter, «\u00a0Enregistrer et fermer\u00a0» enregistre et revient à la fiche, «\u00a0Annuler\u00a0» quitte sans enregistrer.'
        ],
        useCases: [
          'Noter le compte rendu d’une séance.',
          'Comparer la douleur du patient avant et après la séance.',
          'Enregistrer en cours de séance pour ne rien perdre.'
        ]
      },
      {
        title: 'Relire les consultations passées',
        manipulations: [
          'Dans la fiche, ouvrez l’onglet «\u00a0Consultations\u00a0».',
          'Cliquez sur une consultation pour la relire ou la compléter.',
          'Pour ajouter des antécédents, cochez-les par groupe dans la même fenêtre, puis complétez au besoin la ligne (précisions, date, important). La date est facultative.',
          'Il manque une ligne\u00a0? Écrivez-la dans «\u00a0Autre type\u00a0». Pour la proposer à chaque fois, un administrateur du cabinet l’ajoute dans Paramètres, onglet Cabinet, ligne «\u00a0Antécédents à cocher\u00a0».',
          'L’onglet «\u00a0Antécédents\u00a0» les montre année par année, du plus récent au plus ancien. Ceux marqués importants sont aussi rappelés dans «\u00a0Informations médicales\u00a0».',
          'Les onglets «\u00a0Suivi corporel\u00a0» et «\u00a0Facturation\u00a0» montrent le reste du dossier.'
        ],
        useCases: [
          'Se rappeler ce qui a été fait la dernière fois.',
          'Suivre l’évolution d’un patient d’une séance à l’autre.',
          'Vérifier si une consultation a été réglée.'
        ]
      }
    ]
  },
  {
    slug: 'repertoire',
    title: 'Répertoire',
    appRoute: '/repertoire',
    screenshot: '/help/repertoire.png',
    summary: 'Le carnet d’adresses du cabinet\u00a0: médecins, confrères et autres correspondants.',
    actions: [
      {
        title: 'Retrouver un contact',
        manipulations: [
          'Dans le menu, groupe «\u00a0Cabinet\u00a0», cliquez sur Répertoire.',
          'Tapez un nom, une fonction ou une ville dans le champ de recherche.',
          'Pour ne voir que les personnes ou que les sociétés, cliquez sur «\u00a0Personnes\u00a0» ou «\u00a0Sociétés\u00a0».',
          'L’adresse e-mail, le téléphone et la ville s’affichent sur la ligne du contact.'
        ],
        useCases: [
          'Retrouver le téléphone d’un médecin.',
          'Vérifier une adresse avant d’envoyer un courrier.',
          'Chercher un correspondant par sa spécialité.'
        ]
      },
      {
        title: 'Ajouter, modifier ou supprimer un contact',
        manipulations: [
          'Pour ajouter\u00a0: cliquez sur «\u00a0Nouveau contact\u00a0», indiquez au moins un nom ou une organisation, puis «\u00a0Enregistrer le contact\u00a0».',
          'Pour corriger\u00a0: cliquez sur «\u00a0Modifier\u00a0» sur la ligne du contact, changez ce qu’il faut, puis «\u00a0Enregistrer le contact\u00a0».',
          'Pour retirer un contact\u00a0: cliquez sur «\u00a0Supprimer\u00a0» et confirmez.'
        ],
        useCases: [
          'Ajouter un nouveau médecin correspondant.',
          'Corriger un numéro de téléphone qui a changé.',
          'Retirer un contact qui n’exerce plus.'
        ]
      }
    ]
  },
  {
    slug: 'facturation',
    title: 'Comptabilité',
    appRoute: '/facturation',
    screenshot: '/help/facturation.png',
    summary: 'Vos recettes, vos dépenses, vos rétrocessions et le pointage de vos opérations.',
    actions: [
      {
        title: 'Suivre les recettes et les dépenses',
        manipulations: [
          'Dans le menu, cliquez sur Comptabilité\u00a0: les cases du haut donnent vos recettes, vos dépenses et ce qu’il vous reste.',
          'Pour noter un achat ou une charge, cliquez sur «\u00a0Ajouter une dépense\u00a0».',
          'Une dépense saisie par erreur\u00a0? Cliquez sur «\u00a0Supprimer\u00a0» sur sa ligne, dans le pointage des opérations. Une dépense déjà pointée se décoche d’abord.',
          'Pour noter un dépôt de chèques ou d’espèces à la banque, utilisez «\u00a0Remises en banque\u00a0».',
          'Pour récupérer vos chiffres dans un fichier, cliquez sur «\u00a0Exporter\u00a0».'
        ],
        useCases: [
          'Vérifier ce qui a été encaissé ce mois-ci.',
          'Enregistrer le loyer ou un achat de matériel.',
          'Préparer les chiffres pour votre déclaration ou votre comptable.'
        ]
      },
      {
        title: 'Pointer vos opérations',
        manipulations: [
          'Ouvrez Comptabilité avec votre relevé de compte sous les yeux.',
          'Dans «\u00a0Pointage des opérations\u00a0», cochez chaque opération que vous retrouvez sur le relevé.',
          'Cliquez sur «\u00a0À pointer\u00a0» pour ne voir que celles qui restent.',
          'Cliquez sur «\u00a0Date et heure\u00a0» pour suivre l’ordre de passage des patients, comme votre pile de chèques.',
          'La colonne Paiement montre le moyen de paiement, ou «\u00a0Non payée\u00a0», «\u00a0Gratuite\u00a0» ou «\u00a0Pas encore facturée\u00a0».',
          'Au bout de la ligne, deux boutons ouvrent la fiche du patient et la consultation.'
        ],
        useCases: [
          'Vérifier que chaque règlement est bien arrivé sur votre compte.',
          'Repérer un chèque pas encore déposé.'
        ]
      },
      {
        title: 'Reverser une rétrocession à un confrère',
        manipulations: [
          'Dans Mon profil, ligne «\u00a0Banque et rétrocession\u00a0», indiquez le taux et le praticien à qui vous reversez.',
          'Le taux s’applique à vos prochaines factures\u00a0; celles déjà faites ne changent pas.',
          'Pour ne rien reverser sur une consultation, cliquez sur «\u00a0Pas de rétrocession\u00a0» dans son onglet «\u00a0Paiement\u00a0», avant ou après la facture. Le bénéficiaire le voit dans sa comptabilité, sans le nom du patient.',
          'Pour changer le taux d’une seule consultation, cliquez sur «\u00a0Modifier\u00a0» dans le cadre Rétrocession, une fois la facture faite.',
          'Dans Comptabilité, la case violette montre le montant à reverser, ou le total que vous recevez.'
        ],
        useCases: [
          'Reverser chaque mois sa part au titulaire du cabinet.',
          'Ne rien reverser sur une consultation précise.'
        ]
      },
      {
        title: 'Enregistrer le paiement d’une consultation',
        manipulations: [
          'Ouvrez la consultation du patient (depuis sa fiche ou depuis l’Accueil).',
          'Ouvrez l’onglet «\u00a0Paiement\u00a0».',
          'Indiquez le moyen de paiement puis enregistrez.',
          'Chèque signé par un parent ou un proche\u00a0: notez son nom sous la banque et le numéro. Vous le retrouverez dans «\u00a0Remises en banque\u00a0».'
        ],
        useCases: [
          'Le patient règle à la fin de la séance.',
          'Un patient règle plus tard une consultation restée en attente.',
          'Remettre une facture au patient.'
        ]
      }
    ]
  },
  {
    slug: 'statistiques',
    title: 'Statistiques',
    appRoute: '/statistiques',
    screenshot: '/help/statistiques.png',
    summary: 'Les chiffres de votre activité\u00a0: consultations, nouveaux patients, recettes, bénéfice et rendez-vous manqués.',
    actions: [
      {
        title: 'Voir comment va mon activité',
        manipulations: [
          'Dans le menu, cliquez sur Statistiques.',
          'En haut de page, choisissez la période. Avec plusieurs cabinets ou plusieurs praticiens, choisissez aussi lesquels regarder.',
          'Cliquez sur un des cinq indicateurs\u00a0: sa courbe s’affiche dessous, avec la période d’avant en pointillés.',
          'Plus bas, les graphiques détaillent les motifs, les jours, l’âge des patients et les moyens de paiement.'
        ],
        useCases: [
          'Comparer votre activité à celle de l’an dernier.',
          'Savoir comment vos nouveaux patients vous ont connu.',
          'Repérer les mois et les jours les plus calmes.'
        ]
      },
      {
        title: 'Créer mon propre graphique',
        manipulations: [
          'Cliquez sur «\u00a0Créer un graphique\u00a0», puis partez d’un exemple ou répondez aux trois questions\u00a0: quoi compter, réparti selon quoi, sous quelle forme.',
          'L’aperçu se met à jour à chaque réponse. Corrigez le titre si besoin.',
          'Pour que vos collègues le voient, activez «\u00a0Partager avec les praticiens du cabinet\u00a0». Sinon, vous seul le voyez.',
          'Cliquez sur «\u00a0Enregistrer\u00a0»\u00a0: il apparaît dans «\u00a0Mes graphiques\u00a0». Le crayon le modifie, la corbeille le supprime.'
        ],
        useCases: [
          'Suivre les patients souvent absents.',
          'Voir vos recettes année par année.',
          'Partager un graphique avec un associé. Chacun n’y voit que les chiffres auxquels il a droit.'
        ]
      }
    ]
  },
  {
    slug: 'profil',
    title: 'Mon profil',
    appRoute: '/mon-profil',
    screenshot: '/help/profil.png',
    summary: 'Vos informations personnelles, votre mot de passe et vos préférences d’affichage.',
    actions: [
      {
        title: 'Modifier mes informations ou mon mot de passe',
        manipulations: [
          'Ouvrez Mon profil\u00a0: chaque ligne montre votre réglage actuel (identité, numéros professionnels, courriers et factures…).',
          'Cliquez sur «\u00a0Modifier\u00a0» à droite de la ligne, changez ce qu’il faut, puis sur «\u00a0Enregistrer\u00a0».',
          'Pour changer de mot de passe\u00a0: ligne «\u00a0Mot de passe\u00a0», tapez le nouveau mot de passe deux fois.'
        ],
        useCases: [
          'Changer d’adresse e-mail ou de téléphone.',
          'Choisir un nouveau mot de passe.',
          'Mettre à jour les informations qui apparaissent sur vos factures.'
        ]
      },
      {
        title: 'Régler l’affichage à mon goût',
        manipulations: [
          'Rubrique «\u00a0Affichage\u00a0»\u00a0: choisissez des couleurs d’écran claires ou sombres.',
          'Rubrique «\u00a0Agenda\u00a0»\u00a0: choisissez la vue affichée à l’ouverture et ce qui apparaît sur les rendez-vous.',
          'Rubrique «\u00a0Consultations\u00a0»\u00a0: choisissez l’ordre d’affichage des consultations, et l’ordre des éléments à l’écran (motif principal, examen, techniques…) avec les flèches.',
          'Cliquez sur «\u00a0Enregistrer mon profil\u00a0».'
        ],
        useCases: [
          'Reposer vos yeux avec un écran sombre.',
          'Garder le samedi et le dimanche dans l’agenda même quand le cabinet est fermé.',
          'Voir la consultation la plus récente en premier.'
        ]
      }
    ]
  }
];
