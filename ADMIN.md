# Publier le catalogue

La page d’administration est ici :

**https://prumysl.ma/admin**

Elle n’apparaît pas dans le menu, ni dans Google. Enregistrez-la dans les favoris du navigateur que vous utilisez pour le catalogue.

## 0. Ouvrir la page avec le mot de passe

1. Ouvrez **https://prumysl.ma/admin**.
2. Tapez le mot de passe dans la case **Mot de passe**, puis cliquez sur **Entrer**.
3. Si le mot de passe est faux, le message « Mot de passe incorrect » s’affiche. Retapez-le doucement (attention aux majuscules et aux points). Après 5 erreurs, il faut attendre environ 15 minutes.

C’est tout : pas de jeton à coller. Vous arrivez directement dans le catalogue.

La session reste ouverte 12 heures au plus, ou jusqu’à la fermeture du navigateur. **Déconnexion** la ferme tout de suite, et le mot de passe sera redemandé.

## 1. Comment c’est protégé

- Le mot de passe est vérifié par un petit programme Cloudflare (un « Worker »), à l’adresse `prumysl.ma/api/admin`. Le site lui-même ne contient ni le mot de passe, ni de quoi le vérifier.
- La publication passe toujours par GitHub, en coulisses. Le jeton GitHub qui le permet est rangé **uniquement dans Cloudflare**, comme secret du Worker. Il n’est jamais dans la page, ni dans ce navigateur, ni dans le dépôt.
- Le Worker n’accepte que ce dont la page a besoin : lire et modifier `src/data/produits.json` et les photos `assets/img/produits/*.webp`, sur `slahmaid/pr`, branche `main`. Tout le reste est refusé.

Ne copiez jamais le mot de passe ni le jeton dans un message, un fichier du site ou un commit.

## 2. Installation dans Cloudflare (une seule fois)

Le code du Worker est dans `workers/admin-api/`. Il n’est pas publié avec le site.

Le Worker a besoin de quatre secrets. Leurs noms (les valeurs ne s’écrivent nulle part ailleurs que dans Cloudflare) :

| Nom | Ce que c’est |
| --- | --- |
| `ADMIN_PASSWORD_SALT` | donné par le script ci-dessous |
| `ADMIN_PASSWORD_HASH` | donné par le script ci-dessous |
| `SESSION_SECRET` | donné par le script ci-dessous |
| `GITHUB_TOKEN` | le jeton GitHub (voir plus bas) |

**Les trois premiers** : sur votre ordinateur, dans PowerShell, dans le dossier du site :

```
powershell -ExecutionPolicy Bypass -File workers\admin-api\make-secrets.ps1
```

Le script demande le mot de passe deux fois (des étoiles s’affichent), puis affiche les trois valeurs. Il n’enregistre rien. Autre possibilité : `node workers/admin-api/make-secrets.mjs`.

**Le jeton GitHub** :

1. Ouvrez [Générer un jeton fin](https://github.com/settings/personal-access-tokens/new).
2. Nom : `Prumysl catalogue (Cloudflare)`. Choisissez une date d’expiration et notez-la : il faudra le remplacer ce jour-là.
3. **Repository access** : *Only select repositories*, puis uniquement **slahmaid/pr**.
4. **Permissions** → Repository permissions :
   - **Contents** : Read and write (obligatoire).
   - **Actions** : Read-only (pour afficher « en ligne » après la publication).
5. **Generate token**, puis copiez la valeur directement dans Cloudflare, secret `GITHUB_TOKEN`.

Le compte GitHub qui crée le jeton doit avoir le droit de pousser sur `main`.

**Ajouter un secret dans Cloudflare** : Workers & Pages → le Worker `prumysl-admin-api` → Settings → Variables and Secrets → Add. Type **Secret**, le nom exact du tableau, la valeur, puis **Deploy**.

Ou, depuis le dossier `workers/admin-api`, avec Wrangler : `npx wrangler secret put GITHUB_TOKEN` (la valeur est demandée sans s’afficher). Même chose pour les trois autres noms.

**L’adresse** : le Worker répond sur la route `prumysl.ma/api/admin*` (déjà écrite dans `workers/admin-api/wrangler.jsonc`).

## Changer le mot de passe

On ne touche pas à la page. Relancez `powershell -ExecutionPolicy Bypass -File workers\admin-api\make-secrets.ps1` avec le nouveau mot de passe, puis remplacez dans Cloudflare les secrets `ADMIN_PASSWORD_SALT` et `ADMIN_PASSWORD_HASH`. Pour fermer aussi toutes les sessions ouvertes, remplacez `SESSION_SECRET`.

## Changer le jeton GitHub

Créez un nouveau jeton (mêmes réglages), remplacez le secret `GITHUB_TOKEN` dans Cloudflare, puis supprimez l’ancien jeton sur GitHub. Si la page dit « GitHub refuse le jeton enregistré dans Cloudflare », c’est qu’il a expiré ou a été supprimé.

## 3. Articles

Le catalogue (environ 6 800 articles, 9 familles) n’est pas écrit dans la page. L’administration le charge, puis n’affiche que **20 articles par page**.

- **Famille** : menu avec le nombre d’articles de chaque famille, dont Transformateurs & alimentation. **Rechercher** filtre par nom. Les deux se combinent. Changer la famille ou la recherche ramène à la page 1.
- La pagination est celle du site public : première page, précédente, numéros avec des ellipses, suivante, dernière, et la phrase « Page X sur Y · N produits ».
- **Nouvel article** : nom, famille (les 9, ou une famille ajoutée ensuite), description, position, photo facultative. L’identifiant (par exemple `cable-r2v`) est créé à partir du nom. Il reste fixe ensuite, pour ne pas casser les listes de devis déjà enregistrées sur les téléphones des visiteurs.
- **Modifier** et **Supprimer** agissent d’abord dans la liste affichée.
- **Monter**, **Descendre**, ou glisser la poignée `⋮⋮` change la place dans la famille, y compris d’une page à l’autre. Une recherche en cours verrouille ce réordonnancement.
- **Projecteur solaire** est protégé : il reste dans Éclairage extérieur et ne peut pas être supprimé. Les caméras et projecteurs de la gamme Prumysl Solaire ne sont pas dans ce catalogue. Ils restent sur la page `prumysl-solaire.html`, que cette administration ne modifie pas.
- Une photo est réduite dans le navigateur (côté le plus long ≈ 1200 px, fichier WebP) puis enregistrée dans `assets/img/produits/<identifiant>.webp`.

**Enregistrer** dans la fenêtre met la fiche à jour dans la liste. Le site public ne change pas encore.

## 4. Familles

Onglet **Familles** : ajouter, renommer, changer l’icône, réordonner. Renommer ne change pas l’identifiant, donc les articles restent rattachés. L’adresse publique `produits-<identifiant>.html` et le fichier `data/produits-<identifiant>.json` non plus.

Une nouvelle famille reçoit un identifiant tiré du nom (lettres minuscules, chiffres, tirets). Le formulaire montre la page et le fichier qui seront créés. Au prochain déploiement, la construction du site génère cette page et ce JSON à partir de `src/data/produits.json`. Une famille qui contient encore des articles ne peut pas être supprimée.

La phrase sur la page Produits (« Neuf familles, un seul fournisseur. » aujourd’hui) suit le nombre de familles au prochain déploiement.

## 5. Publier

Le bandeau **Modifications non publiées** rappelle que rien n’est encore sur le site. **Publier** envoie le catalogue et les photos dans **un seul commit**. Le site ne peut donc pas se construire avec un article sans sa photo, ou l’inverse.

Si quelqu’un a modifié le fichier entre-temps, la publication est refusée, la liste est rechargée depuis GitHub, et un message le dit. Il faut refaire le changement.

Le fichier dépasse 1 Mo. S’il est trop gros pour l’API « contents » de GitHub, la page le lit et l’écrit par l’API git (blobs), qui accepte le catalogue entier. La publication reste un seul commit : `src/data/produits.json` et les photos.

Le déploiement reconstruit le site : une page et un fichier JSON par famille, plus un index de recherche chargé seulement quand un visiteur tape dans le champ. Le fichier `produits.json` reste la source unique des articles.

Ensuite la page suit le workflow *Deploy to GitHub Pages*. Quand il est vert, le lien **Voir le catalogue en ligne** ouvre `https://prumysl.ma/produits`. Comptez en général une minute. Si le jeton GitHub rangé dans Cloudflare n’a pas la permission Actions, le commit est quand même sur `main`, mais le statut ne s’affiche pas.

Un article sans photo garde le cadre blanc d’aujourd’hui. Un article avec photo l’affiche, avec un texte alternatif égal au nom.

## 6. Essai sans Cloudflare (mode démonstration)

En local, après `node build.mjs`, lancez `node dev-server.mjs`, puis ouvrez `http://localhost:4173/admin.html?mock=1`.

Le même écran s’ouvre après un mot de passe. En démonstration, n’importe quel mot de passe fonctionne (sauf un qui contient « refuse », pour voir le message d’erreur). Le catalogue est lu dans `data/produits.json`, rien n’est envoyé à GitHub ni au Worker. Utile pour vérifier l’écran, pas pour publier.
