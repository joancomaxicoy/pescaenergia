# Adaptació de generadors d'energia (solar) — BalenyaSostenible

Documentació de l'adaptació del programa de gestió energètica (originalment pescaraenergia) per a la cooperativa BalenyaSostenible, centrada en la generació fotovoltaica rebuda per MQTT.

---

## 1. Objectiu

Fer que el programa recepti **només** la generació solar realment enviada pel broker MQTT de Balenya i que sigui fàcilment replicable en altres cooperatives.

A Balenya es rep només un generador real:
- **Codi**: `giravolt`
- **Nom**: Generació Simulada
- **Topic MQTT**: `balenya/Generacio-simulada`
- **UUID a BD**: `gen-giravolt`

Els altres dos generadors que venien configurats (`residencia`, `sala-polivalent`) no interessen per a Balenya i s'han desactivat (`active: false`) perquè no apareguin seleccionables al dashboard ni es subscrigui al seu topic.

---

## 2. Fitxers modificats

| Fitxer | Canvi |
|--------|-------|
| `src/config/energy-generators.yml` | Afegits camps `scale` i `power_unit` als 3 generadors; `active: false` a `residencia` i `sala-polivalent` |
| `src/utils/configLoader.js` | Nous mètodes: `getGeneratorScale(code)`, `getGeneratorPowerUnit(code)`, `getGeneratorByTopic(topic)`; `getActiveGenerators()` retorna `scale`, `power_unit`, `topic_pattern`, `topics`; `getActiveGeneratorTopics()` suporta `mqtt_topics` (array) i `topic_pattern` amb wildcards |
| `src/config/device-metrics-config.js` | `isTimeSeriesMetric()` tolera camps nous per a `GENERATOR` (qualsevol camp no ignorat ni de estat es considera sèrie temporal si és numèric); `getDeviceTypeFromTopic()` suporta patrons de topic |
| `src/services/mqtt/normalizerService.js` | Suport a patrons regex (`dynamicPatterns`) i topics múltiples per generador; `setupDynamicParsers()` i `normalize()` actualitzats |
| `src/services/userParticipationService.js` | Nou mètode `getAvailableGeneratorsWithData(hours)` per filtrar només generadors amb dades recents a `energy_metrics` |
| `src/routes/userParticipation.js` | Endpoint `GET /api/user-participation/generators` accepta `?withData=true&hours=24` |
| `src/routes/balanc.js` | Escala hardcoded eliminada; usa `configLoader.getGeneratorScale()` |
| `src/routes/admin.js` | Idem |
| `src/routes/statistics.js` | Idem |
| `src/services/balancEnergeticService.js` | Idem |
| `src/services/statisticsService.js` | Idem |
| `src/scripts/backfillInterpolation.js` | Idem |
| `src/scripts/revertInterpolation.js` | Idem |
| `src/services/automation/AutomationManager.js` | Conversió kW→W segons `power_unit` del generador resolt pel topic |

---

## 3. Configuració actual del YAML

```yaml
giravolt:
  active: true
  name: Generació Simulada
  mqtt_topic: balenya/Generacio-simulada
  scale: 100
  power_unit: kW

residencia:
  active: false
  name: Generació Residència
  mqtt_topic: balenya/generacio_Residencia
  scale: 1000
  power_unit: kW

sala-polivalent:
  active: false
  name: Generació Sala Polivalent
  mqtt_topic: balenya/generacio_SalaPolivalent
  scale: 1000
  power_unit: kW
```

**Notes:**
- La clau (`giravolt`) és l'identificador estable. No s'ha canviat a `simulada` per no trencar dades històriques (`gen-giravolt` a BD, `user_participation`, `balanc_energetic`).
- `mqtt_topic` ha de coincidir **exactament** amb el que envia el broker.
- `scale`: factor per convertir el valor brut del generador a kWh al càlcul de balanç. Default `1` si no s'especifica.
- `power_unit`: `kW` (default) o `W`. Determina si l'AutomationManager multiplica per 1000 o no.

---

## 4. Com afegir un nou generador (replicabilitat)

Per afegir un generador a una altra cooperativa **no cal tocar cap fitxer de codi**, només editar el YAML:

```yaml
aerogenerador-principal:
  active: true
  name: Aerogenerador Principal
  mqtt_topic: cooperativa/Aerogenerador-01
  scale: 1000
  power_unit: kW
  # Opcional: si el topic pot variar, usar un patró regex
  # topic_pattern: "^cooperativa/Aerogenerador-[0-9]+$"
```

Passos:
1. Editar `src/config/energy-generators.yml` amb el nou generador.
2. Reiniciar el programa (o recarregar configuració).
3. Verificar als logs: `Parsers dinámicos configurados` ha de mostrar el nou topic.
4. Assignar participacions als usuaris via API/admin si cal.

---

## 5. Passos per aplicar els canvis

1. Reiniciar el servidor Node (o el contenidor Docker).
2. Verificar als logs:
   - `Parsers dinámicos configurados` (generadors exactes + patterns).
   - `Topics de generadores activos extraídos` ha de contenir només `balenya/Generacio-simulada`.
3. Provar l'endpoint:
   ```bash
   GET /api/user-participation/generators?withData=true&hours=24
   ```
   Ha de retornar només `giravolt`.
4. Executar tests:
   ```bash
   npm test
   ```
   (25/25 passen).

---

## 6. Dades històriques

- Desactivar un generador (`active: false`) **no borra** les seves dades antigues a la taula `energy_metrics` ni de `user_participation`.
- Si cal eliminar completament un generador, cal fer migració SQL manual (no inclosa aquí per no tocar res del programa).

---

## 7. Resum de propostes aplicades (1–5)

| # | Proposta | Aplicat |
|---|----------|---------|
| 1 | Scales centralitzades al YAML (camp `scale`) | ✅ |
| 2 | Tolerància a camps nous de generadors (isTimeSeriesMetric genèric per GENERATOR) | ✅ |
| 3 | Unitat de potència configurable (`power_unit: kW/W`) | ✅ |
| 4 | Filtrar generadors per recepció real (`getAvailableGeneratorsWithData`) | ✅ |
| 5 | Suport a patrons de topic i múltiples topics per generador | ✅ |

---

*Fitxer generat automàticament com a registre de l'adaptació per a BalenyaSostenible. No modifica cap lògica del programa, només documenta els canvis realitzats.*