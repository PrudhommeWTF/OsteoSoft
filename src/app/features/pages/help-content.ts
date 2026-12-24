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
        title: 'Lire les chiffres et les paiements en attente',
        manipulations: [
          'En haut de page, lisez les quatre chiffres\u00a0: consultations du jour, rendez-vous à venir, patients actifs, encaissé ce mois.',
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
          'Cliquez sur «\u00a0Créer le rendez-vous\u00a0». Il n’y a pas de durée à saisir\u00a0: la durée d’une séance se règle une fois pour toutes dans Paramètres.'
        ],
        useCases: [
          'Un patient appelle pour prendre rendez-vous.',
          'Réserver un horaire pour une personne qui n’a pas encore de fiche.',
          'Bloquer un horaire pour un congé ou une réunion.'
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
        title: 'Changer la période affichée',
        manipulations: [
          'Choisissez la vue\u00a0: Jour, 3 jours, Semaine ou Mois.',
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
    summary: 'Tout ce qui concerne un patient\u00a0: ses coordonnées, ses consultations, son suivi corporel et ses factures.',
    actions: [
      {
        title: 'Utiliser les boutons en haut de la fiche',
        manipulations: [
          '«\u00a0Nouvelle consultation\u00a0»\u00a0: ouvre l’écran de consultation pour ce patient.',
          '«\u00a0Prendre rendez-vous\u00a0»\u00a0: ouvre l’agenda avec ce patient déjà choisi.',
          '«\u00a0Courrier\u00a0»\u00a0: prépare un courrier pour ce patient.',
          '«\u00a0Historique\u00a0»\u00a0: montre les modifications apportées à la fiche.',
          '«\u00a0Modifier la fiche\u00a0»\u00a0: permet de corriger les coordonnées et les informations, puis d’enregistrer.',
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
          'Remplissez ce qui vous est utile\u00a0: motif, examen, techniques réalisées, remarques. Tout est facultatif.',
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
    title: 'Facturation',
    appRoute: '/facturation',
    screenshot: '/help/facturation.png',
    summary: 'Ce qui entre (recettes) et ce qui sort (dépenses) de votre cabinet, et le modèle de vos factures.',
    actions: [
      {
        title: 'Suivre les recettes et les dépenses',
        manipulations: [
          'Dans le menu, cliquez sur Facturation\u00a0: l’onglet «\u00a0Opérations\u00a0» liste les recettes et les dépenses.',
          'Pour noter un achat ou une charge, cliquez sur «\u00a0Ajouter une dépense\u00a0».',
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
        title: 'Enregistrer le paiement d’une consultation',
        manipulations: [
          'Ouvrez la consultation du patient (depuis sa fiche ou depuis l’Accueil).',
          'Ouvrez l’onglet «\u00a0Paiement\u00a0».',
          'Indiquez le moyen de paiement puis enregistrez.'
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
    summary: 'Les chiffres de votre activité\u00a0: vos patients, vos consultations, vos recettes et vos bénéfices.',
    actions: [
      {
        title: 'Choisir la période et la rubrique',
        manipulations: [
          'Dans le menu, cliquez sur Statistiques.',
          'En haut de page, choisissez la «\u00a0Période affichée\u00a0»\u00a0: cette année ou les dernières années.',
          'Cliquez sur une rubrique\u00a0: Patients, Consultations, Recettes et bénéfices, ou Par praticien.',
          'Sous chaque titre, une phrase explique comment lire le graphique ou le tableau.'
        ],
        useCases: [
          'Voir si votre activité augmente d’une année sur l’autre.',
          'Repérer les mois les plus calmes.',
          'Savoir d’où viennent vos patients.'
        ]
      },
      {
        title: 'Regarder un graphique de plus près',
        manipulations: [
          'Cliquez sur «\u00a0Agrandir\u00a0» pour afficher un graphique en grand, puis sur «\u00a0Réduire\u00a0» pour revenir.',
          'Passez la souris sur un point ou une barre pour lire le chiffre exact.',
          'Dans les classements, cliquez sur le nom d’un patient pour ouvrir sa fiche.'
        ],
        useCases: [
          'Lire précisément le chiffre d’un mois.',
          'Montrer un graphique à un associé.',
          'Retrouver un patient venu très souvent.'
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
          'Ouvrez Mon profil puis choisissez la rubrique\u00a0: Identité, Informations professionnelles, Courriers et factures…',
          'Modifiez les champs voulus.',
          'Pour changer de mot de passe\u00a0: rubrique «\u00a0Mot de passe\u00a0», tapez le nouveau mot de passe deux fois.',
          'Cliquez sur «\u00a0Enregistrer mon profil\u00a0» en bas de page\u00a0: toutes les rubriques sont enregistrées en une seule fois.'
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
          'Rubrique «\u00a0Consultations\u00a0»\u00a0: choisissez l’ordre d’affichage des consultations.',
          'Cliquez sur «\u00a0Enregistrer mon profil\u00a0».'
        ],
        useCases: [
          'Reposer vos yeux avec un écran sombre.',
          'Afficher le week-end dans l’agenda si vous travaillez le samedi.',
          'Voir la consultation la plus récente en premier.'
        ]
      }
    ]
  }
];
