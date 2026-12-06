#!/bin/sh
# Fetches the FlightGear cockpits used by tools/cockpit2gltf.py into vendor/fg-models/ (GPL-2.0 sources).
set -e
cd "$(dirname "$0")/.."
PY=.venv/bin/python
$PY tools/fg_fetch.py franck-vmd/Boeing-777-Flightgear Aircraft/777-VMD 777-VMD/Models/Cockpit/flightdeck-300.xml \
  vendor/fg-models/777ck 'EFB|CDU|Hud|hud|KC-panel|chronometer|marker'
$PY tools/fg_fetch.py YV3399/737-800YV Aircraft/737-800YV Models/737-800.xml vendor/fg-models/737ck \
  '(Liveries|Effects|Autopush|737-800\.ac|Wing|HorzStab|VertStab|Engine|engine|Gear|gear|Lights|lights|Doors|door|Tail|tail|Flap|flap|Slat|slat|Spoiler|Aileron|Elevator|Rudder|reverser|Reverser|Fan|fan|cabin|Cabin|Wingflex|APU|winglet|Services|passengers)'
$PY tools/fg_fetch.py legoboyvdlp/A320-family Aircraft/A320-family Models/A320-200-CFM.xml vendor/fg-models/a320ck \
  '(Fuselage|Effects|Services|Lights|Generic|Airport|groundservices|empty\.ac|Cabin|cabin|Pushback|Particles|EFB|efb|MCDU|DCDU|Human|pilot)'
$PY tools/fg_fetch.py c172p-team/c172p Aircraft/c172p Models/c172p.xml vendor/fg-models/c172ck \
  '(Effects|Exterior|Human|Liveries|Immat|Baggages|fg1000|garmin|FE-ELT|control-lock|bushkit|pontoon|skis|tyre|damage|amphibious|floats|c172sp|c172-common)'
for id in 777-300ER 737-800 A320 c172p; do $PY tools/cockpit2gltf.py tools/cockpits.json $id; done
