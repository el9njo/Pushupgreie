# Pushupgreie

Pushupteller for 2027. Målet er 1 pushup 1. januar, 2 den 2. januar, og så videre til 365 på nyttårsaften.

Siden ligger på GitHub Pages. Innlogging og tall ligger i Firebase (gratisplanen Spark holder).

## Oppsett

### 1. Lag Firebase-prosjektet

1. Gå til <https://console.firebase.google.com> og lag et nytt prosjekt. Google Analytics trengs ikke.
2. Åpne **Authentication**, trykk **Get started** og slå på **Email/Password**.
3. Under **Users**, trykk **Add user** og lag din egen bruker. Kopier **User UID**.
4. Åpne **Firestore Database** og lag en database i **production mode**. Velg en plassering i Europa.
5. Gå til **Project settings**, legg til en **Web app** (`</>`) uten Firebase Hosting, og kopier verdiene i `firebaseConfig`.

### 2. Fyll inn verdiene

1. I `config.js`: lim inn `apiKey`, `authDomain`, `projectId`, `appId` og UID-en din som `adminUid`.
2. I `firestore.rules`: bytt ut `LIM_INN_DIN_UID` med samme UID.
3. I Firebase, under **Firestore Database → Rules**: lim inn hele `firestore.rules` og trykk **Publish**.

### 3. Legg ut siden

1. Commit og push til `main`.
2. På GitHub, under **Settings → Pages**: velg **Deploy from a branch**, `main` og `/ (root)`.
3. Siden ligger på <https://pushupkonk.no>.

Første gang du logger inn, velger du navnet ditt. Deretter lager du en invitasjonslenke under **Meny → Deltakere** og deler den.

## Hvem kan gjøre hva

- Nye deltakere lager sin egen bruker gjennom en invitasjonslenke. Bare du kan lage og stoppe lenken, og den varer i 7 dager.
- Alle kan lage ligaer med opptil 15 medlemmer. Den som styrer ligaen, lager og stopper lenken til den.
- Ligalenker kan også slippe inn nye brukere. Det kan du slå av under **Deltakere**.
- Bare du kan fjerne tilgang eller slette andre. Sletter du noen under **Deltakere**, blir selve innloggingen liggende i Firebase under **Authentication → Users**.
- Hver deltaker kan slette sin egen konto og alt som er lagret om seg.
- Hver deltaker kan endre sitt eget navn under **Meny → Endre navn**. Du kan endre alles.
- Hver deltaker fører bare sine egne tall, og velger under **Meny → Hvem ser pushupsene mine?** om alle eller bare utvalgte får se dem.
- Alle deltakere ser navnene på de andre, og sin egen plass blant alle.
- På nettsiden følger du de samme reglene som de andre. I Firebase-konsollen kan du likevel se og endre alt, siden du eier prosjektet.
- Uten tilgang ser man bare innloggingssiden. Noen med teknisk innsikt kan lage seg en konto i Firebase, men den gir ikke tilgang uten en gyldig invitasjonslenke.
- Koden i repoet er synlig for alle hvis repoet er offentlig. Verdiene i `config.js` er ikke hemmelige. Ikke legg passord i repoet.

## Hvor dataene ligger i Firestore

- `players`: navn og tilgang.
- `logs`: pushups per dag, og hvem som får se dem.
- `scores`: totalen til hver deltaker, uten navn. Brukes til å regne ut plassen. En teknisk kyndig deltaker kan hente disse totalene, men ikke se hvem de tilhører.
- `private`: hvilken total som hører til hvem, og når personen ble med.
- `invites`: invitasjonslenkene som gjelder nå, også til ligaene.
- `leagues`: navn, medlemmer og lenke for hver liga. Under `members` ligger navnet og totalen til hvert medlem.
- `settings`: om ligalenker slipper inn nye brukere.

Når `firestore.rules` endres, må du lime den inn på nytt i Firebase og trykke **Publish**.

## Kjøre lokalt

`python3 -m http.server` i mappa, og åpne <http://localhost:8000>.

Hva som lagres, står i `personvern.html`. Oppdater den når appen begynner å lagre noe nytt.
