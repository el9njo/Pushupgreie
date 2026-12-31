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
3. Siden kommer på <https://el9njo.github.io/Pushupgreie/>.

Første gang du logger inn, velger du navnet ditt. Deretter legger du til andre under **Deltakere**.

## Hvem kan gjøre hva

- Bare du kan legge til deltakere og fjerne tilgang.
- Hver deltaker kan endre sitt eget navn under **Meny → Endre navn**. Du kan endre alles.
- Hver deltaker fører bare sine egne tall, og velger under **Meny → Hvem ser pushupsene mine?** om alle eller bare utvalgte får se dem.
- Alle deltakere ser navnene på de andre, og sin egen plass blant alle.
- På nettsiden følger du de samme reglene som de andre. I Firebase-konsollen kan du likevel se og endre alt, siden du eier prosjektet.
- Uten tilgang ser man bare innloggingssiden. Noen med teknisk innsikt kan lage seg en konto i Firebase, men den gir ikke tilgang før du har lagt inn personen.
- Koden i repoet er synlig for alle hvis repoet er offentlig. Verdiene i `config.js` er ikke hemmelige. Ikke legg passord i repoet.

## Hvor dataene ligger i Firestore

- `players`: navn og tilgang.
- `logs`: pushups per dag, og hvem som får se dem.
- `scores`: totalen til hver deltaker, uten navn. Brukes til å regne ut plassen. En teknisk kyndig deltaker kan hente disse totalene, men ikke se hvem de tilhører.
- `private`: hvilken total som hører til hvem.

Når `firestore.rules` endres, må du lime den inn på nytt i Firebase og trykke **Publish**.

## Kjøre lokalt

`python3 -m http.server` i mappa, og åpne <http://localhost:8000>.
