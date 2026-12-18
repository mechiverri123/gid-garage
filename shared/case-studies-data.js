// Published case studies (real jobs). The Case Studies tool (/jarvis/case-studies) rewrites this
// file when the owner publishes or removes one; keep it plain JSON inside the array.
// Rules: shared/case-study-publish.js. Tests: tests/site-pages.test.js, tests/case-study-publish.test.js
export const CASE_STUDY_DATA = [
  {
    "slug": "2005-nissan-titan-cylinder-6-misfire-coil-pack",
    "serviceId": "diag",
    "month": "July 2026",
    "vehicle": "2005 Nissan Titan 5.6L V8",
    "mileage": "over 250,000 miles",
    "title": "2005 Nissan Titan Misfire: Bad Coil Pack | GID Garage Flagstaff",
    "description": "A 2005 Nissan Titan with over 250k miles developed a cylinder 6 misfire right after new spark plugs. We confirmed a failed coil pack and fixed it on site.",
    "h1": "2005 Nissan Titan: Cylinder 6 Misfire After a Spark Plug Job",
    "complaint": "The truck started misfiring on cylinder 6 shortly after its spark plugs were replaced.",
    "diagnosis": "We scanned the truck on site and confirmed the cylinder 6 misfire was caused by a bad ignition coil pack — not the new plugs.",
    "repair": "Replaced the cylinder 6 coil pack, then rescanned the truck.",
    "outcome": "The rescan came back clean — the misfire was resolved, and the truck never had to go to a shop.",
    "lesson": "A misfire that shows up right after a tune-up isn't always the new parts. On a high-mileage engine, the coil feeding that cylinder can be the real failure — testing first saves replacing parts that are fine.",
    "photos": [
      {
        "src": "/case/titan-coil-old-new.webp",
        "alt": "Failed coil pack next to the new replacement"
      },
      {
        "src": "/case/titan-coil-installed.webp",
        "alt": "Coil pack area on the 5.6L V8"
      }
    ]
  },
  {
    "slug": "2014-jeep-cherokee-misfire-spark-plugs-coils-plenum-gasket",
    "serviceId": "diag",
    "month": "July 2026",
    "vehicle": "2014 Jeep Cherokee 3.2L V6",
    "mileage": "over 200,000 miles",
    "title": "2014 Jeep Cherokee 3.2L Misfire Fix | GID Garage Flagstaff",
    "description": "Cylinder 5 misfire on a 2014 Jeep Cherokee 3.2L. All six spark plugs and coils replaced on site, including intake plenum removal and a new gasket.",
    "h1": "2014 Jeep Cherokee 3.2L: Misfire on Cylinder 5",
    "complaint": "A misfire on cylinder 5. The owner wanted the ignition refreshed rather than chasing one cylinder at a time.",
    "diagnosis": "On the 3.2L V6, the rear bank's plugs and coils sit under the upper intake plenum, so the plenum has to come off to reach them — and its gasket has to be replaced when it goes back on.",
    "repair": "Removed the upper intake plenum, replaced all six spark plugs and all six ignition coils, and reinstalled the plenum with a new gasket set — about 4.5 hours, done where the Jeep was parked.",
    "outcome": "New plugs and coils in all six cylinders. We also flagged oil seepage at cylinder 5 (a valve cover gasket to watch) and a transmission code that showed on the before-and-after scans, so the owner knows what to keep an eye on.",
    "lesson": "On engines where half the plugs hide under the intake, doing all six at once means paying for that teardown only once.",
    "photos": [
      {
        "src": "/case/cherokee-plenum-off.webp",
        "alt": "Upper intake plenum removed, ports covered"
      },
      {
        "src": "/case/cherokee-intake-removed.webp",
        "alt": "Rear bank coils exposed with the intake off"
      },
      {
        "src": "/case/cherokee-old-plugs.webp",
        "alt": "All six old spark plugs removed"
      },
      {
        "src": "/case/cherokee-plug-old-new.webp",
        "alt": "An old spark plug next to a new one"
      }
    ]
  },
  {
    "slug": "2021-chevrolet-blazer-no-start-battery-replacement",
    "serviceId": "battery",
    "month": "August 2026",
    "vehicle": "2021 Chevrolet Blazer RS",
    "mileage": null,
    "title": "2021 Chevy Blazer Won't Start: Battery Fix | GID Garage Flagstaff",
    "description": "A 2021 Chevrolet Blazer RS wouldn't start. We tested it where it sat, a battery health report confirmed a failed battery, and we installed a new AGM battery.",
    "h1": "2021 Chevrolet Blazer RS: Won't Start",
    "complaint": "The Blazer wouldn't start, and the owner wanted to know why before spending money on parts.",
    "diagnosis": "We came to the vehicle, scanned it, and ran a battery health test. The report confirmed the battery had failed.",
    "repair": "Installed a new Duralast Platinum Elite AGM battery (group 94R / H7) and rescanned.",
    "outcome": "The Blazer was back on the road without a tow, and the owner got the battery health report with the invoice.",
    "lesson": "A no-start isn't always the battery — a quick test on site tells you what failed before you buy anything.",
    "photos": [
      {
        "src": "/case/blazer-old-battery.webp",
        "alt": "Original battery before replacement"
      },
      {
        "src": "/case/blazer-new-battery.webp",
        "alt": "New Duralast AGM battery installed"
      },
      {
        "src": "/case/blazer-old-vs-new.webp",
        "alt": "Old battery next to the new AGM battery"
      }
    ]
  },
  {
    "slug": "2020-subaru-outback-brakes-spark-plugs-throttle-body",
    "serviceId": "brakes",
    "month": "September 2026",
    "vehicle": "2020 Subaru Outback 2.5L",
    "mileage": "about 50,000 miles",
    "title": "2020 Subaru Outback Brakes & Tune-Up | GID Garage Flagstaff",
    "description": "Front pads and rotors, spark plugs, PCV valve and a MAF and throttle body cleaning on a 2020 Subaru Outback, using genuine parts the owner supplied.",
    "h1": "2020 Subaru Outback: Brakes, Plugs & a Very Dirty Throttle Body",
    "complaint": "The owner had already bought genuine Subaru parts and wanted the work done at home: front brake pads and rotors, spark plugs, PCV valve and hose, and a MAF sensor and throttle body cleaning.",
    "diagnosis": "During the cleaning, the MAF sensor had only light debris — nothing concerning — but the throttle body was significantly dirty.",
    "repair": "Replaced the front pads and rotors (caliper bracket bolts 99.6 ft-lb, slide pins 25 ft-lb, lug nuts 89 ft-lb), replaced the spark plugs (14 ft-lb), replaced the PCV valve and connector hose, and cleaned the MAF sensor and throttle body with the CRC cleaners made for each.",
    "outcome": "Everything done in one visit at the owner's home with the owner's own parts, torqued to spec.",
    "lesson": "Customer-supplied parts are welcome. And a throttle body can get dirty well before 60k miles — cleaning it is quick while you're already in there.",
    "photos": [
      {
        "src": "/case/outback-brakes-before.webp",
        "alt": "Front brake before: worn rotor and pads"
      },
      {
        "src": "/case/outback-brakes-after.webp",
        "alt": "Front brake after: new rotor and pads"
      },
      {
        "src": "/case/outback-throttle-before.webp",
        "alt": "Throttle body before cleaning"
      },
      {
        "src": "/case/outback-throttle-after.webp",
        "alt": "Throttle body after cleaning"
      },
      {
        "src": "/case/outback-spark-plugs.webp",
        "alt": "Old and new spark plugs"
      },
      {
        "src": "/case/outback-hub.webp",
        "alt": "Hub and dust shield with the old rotor off"
      },
      {
        "src": "/case/outback-caliper-bracket.webp",
        "alt": "Cleaning the caliper bracket before reassembly"
      },
      {
        "src": "/case/outback-new-pads.webp",
        "alt": "New pads in the caliper bracket"
      },
      {
        "src": "/case/outback-pcv.webp",
        "alt": "New PCV valve and connector hose"
      },
      {
        "src": "/case/outback-old-plugs.webp",
        "alt": "The old spark plugs"
      }
    ]
  },
  {
    "slug": "2014-chevrolet-corvette-z51-brake-pads-all-four-wheels",
    "serviceId": "brakes",
    "month": "October 2026",
    "vehicle": "2014 Chevrolet Corvette Z51 6.2L",
    "mileage": "about 42,000 miles",
    "title": "2014 Corvette Z51 Brake Pads, All Four Wheels | GID Garage Flagstaff",
    "description": "All eight brake pads replaced on a 2014 Corvette Z51 in a Flagstaff parking lot, lifted only at the factory jack points, with new hardware and pins set to spec.",
    "h1": "2014 Chevrolet Corvette Z51: New Brake Pads on All Four Wheels",
    "complaint": "The owner wanted the brake pads replaced at all four wheels.",
    "diagnosis": "The Corvette's four-piston calipers hold two pads each, so a full pad job is eight pads. A low car like this has to be lifted only at the factory lift points, or the underbody gets damaged.",
    "repair": "Lifted the car with C7 lift pucks in the factory jack points only. Replaced all eight pads with premium ceramic pads and fresh hardware, set the retaining pins to spec (flush at the rear, seated at the front), and torqued all 20 lug nuts to 100 ft-lb.",
    "outcome": "The pedal was pumped up and felt firm before the car left. All done in a parking lot, with no trip to a shop.",
    "lesson": "Performance cars are fine to service on site, as long as they're lifted at the right points and every pin and lug nut goes back to spec.",
    "photos": [
      {
        "src": "/case/corvette-lifted.webp",
        "alt": "Corvette lifted at the factory jack point in a parking lot"
      },
      {
        "src": "/case/corvette-front-before.webp",
        "alt": "Front caliper with the old pads in place"
      },
      {
        "src": "/case/corvette-old-vs-new-pads.webp",
        "alt": "Worn pad next to the new ceramic pad"
      },
      {
        "src": "/case/corvette-new-pads-installed.webp",
        "alt": "New pads and hardware in the caliper"
      },
      {
        "src": "/case/corvette-rear-lift-points.webp",
        "alt": "Rear of the car lifted with a service puck"
      }
    ]
  },
  {
    "slug": "2006-toyota-4runner-dead-leaking-battery-replacement",
    "serviceId": "battery",
    "month": "November 2026",
    "vehicle": "2006 Toyota 4Runner 4.0L V6",
    "mileage": "about 245,000 miles",
    "title": "2006 Toyota 4Runner Dead, Leaking Battery | GID Garage Flagstaff",
    "description": "A 2006 Toyota 4Runner's four-year-old battery was dead, leaking and had a snapped terminal. We replaced it on site and checked the charging system.",
    "h1": "2006 Toyota 4Runner: A Dead Battery That Was Leaking",
    "complaint": "The 4Runner's battery had died.",
    "diagnosis": "The battery was about four years old and completely gone. It was leaking, and one terminal had snapped off.",
    "repair": "Installed a new battery with a three-year warranty, then tested it: 12.67 volts at rest, and 14.07 volts running with the A/C, headlights and radio on.",
    "outcome": "New battery in and the charging system confirmed good, so the owner knew the alternator wasn't the problem.",
    "lesson": "Batteries around Flagstaff rarely make it much past four years. A leaking or cracked battery should come out right away: the acid eats the cables and the tray.",
    "photos": [
      {
        "src": "/case/4runner-old-battery.webp",
        "alt": "Old battery with a snapped terminal and leaking acid"
      },
      {
        "src": "/case/4runner-new-battery-rest.webp",
        "alt": "New battery reading 12.67 volts at rest"
      },
      {
        "src": "/case/4runner-charging-test.webp",
        "alt": "Charging test: 14.07 volts with the engine running"
      }
    ]
  },
  {
    "slug": "2009-cadillac-dts-power-steering-line-cut-on-heat-shield",
    "serviceId": "repair",
    "month": "November 2026",
    "vehicle": "2009 Cadillac DTS",
    "mileage": "about 125,000 miles",
    "title": "2009 Cadillac DTS Power Steering Line Fix | GID Garage Flagstaff",
    "description": "A missing retainer let the high-pressure power steering line on a 2009 Cadillac DTS rub through on a heat shield. We replaced and rerouted it on site.",
    "h1": "2009 Cadillac DTS: Power Steering Line Cut on a Heat Shield",
    "complaint": "The power steering needed looking at.",
    "diagnosis": "The retainer that holds the high-pressure power steering line in place was missing. Without it, the line had moved against a heat shield and been cut.",
    "repair": "Replaced the high-pressure line, the retainer and the O-rings, refilled with fresh power steering fluid and bled the system. The new line was routed so it can't chafe again.",
    "outcome": "Power steering restored with a new, properly secured line.",
    "lesson": "Fixing the line alone isn't enough. If the part that holds it in place is missing, the new line will wear through the same way.",
    "photos": [
      {
        "src": "/case/dts-old-vs-new-line.webp",
        "alt": "Old power steering pressure line next to the new one"
      },
      {
        "src": "/case/dts-failure-point.webp",
        "alt": "Where the old line rubbed through, with the new line rerouted"
      },
      {
        "src": "/case/dts-new-line-installed.webp",
        "alt": "New pressure line installed"
      }
    ]
  },
  {
    "slug": "2022-chevrolet-silverado-hd-diesel-melted-belt-tensioner",
    "serviceId": "repair",
    "month": "November 2026",
    "vehicle": "2022 Chevrolet Silverado HD 6.6L Diesel",
    "mileage": "about 259,000 miles",
    "title": "2022 Silverado HD Diesel: Melted Belt Tensioner | GID Garage Flagstaff",
    "description": "The serpentine belt came off a 2022 Silverado HD diesel while driving. The belt tensioner pulley had melted. New tensioner and belt installed on site.",
    "h1": "2022 Chevrolet Silverado HD Diesel: Belt Came Off While Driving",
    "complaint": "The serpentine belt came off while the truck was being driven.",
    "diagnosis": "The belt tensioner had failed and its pulley had melted, so it could no longer hold the belt.",
    "repair": "Installed a new belt tensioner and a new serpentine belt, and checked that the belt sat correctly on the alternator, A/C compressor and power steering pulleys.",
    "outcome": "The truck was back to work. We also pointed out a small coolant leak and told the owner to keep an eye on it and top it off as needed.",
    "lesson": "When a belt comes off, the belt is often fine. The tensioner or a pulley usually failed first, and a new belt alone will come off again.",
    "photos": [
      {
        "src": "/case/silverado-hd-melted-tensioner.webp",
        "alt": "The failed tensioner with its melted pulley"
      },
      {
        "src": "/case/silverado-hd-new-vs-old-tensioner.webp",
        "alt": "New tensioner and belt next to the old tensioner"
      },
      {
        "src": "/case/silverado-hd-new-tensioner-installed.webp",
        "alt": "New tensioner installed on the engine"
      }
    ]
  },
  {
    "slug": "2004-jeep-grand-cherokee-headlight-out-severed-wire",
    "serviceId": "diag",
    "month": "December 2026",
    "vehicle": "2004 Jeep Grand Cherokee",
    "mileage": null,
    "title": "2004 Jeep Grand Cherokee Headlight Out | GID Garage Flagstaff",
    "description": "A 2004 Jeep Grand Cherokee's low beam stopped working. We traced it to a wire cut through at the chassis and repaired all three damaged wires on site.",
    "h1": "2004 Jeep Grand Cherokee: Headlight Won't Turn On",
    "complaint": "One headlight wouldn't turn on.",
    "diagnosis": "We traced the circuit and found the brown 12-volt low beam wire cut all the way through where it passes the chassis. The black and pink 12-volt signal wire and the black ground wire next to it were torn too.",
    "repair": "Repaired all three wires: each one soldered twice, insulated twice and put back in loom so it is protected where it runs.",
    "outcome": "Every light on the Jeep was checked and working before we left.",
    "lesson": "A headlight that's out isn't always the bulb. On an older vehicle, check the wiring where it rubs against the body.",
    "photos": [
      {
        "src": "/case/grand-cherokee-wire-at-chassis.webp",
        "alt": "The damaged wiring where it passes the chassis"
      },
      {
        "src": "/case/grand-cherokee-severed-wires.webp",
        "alt": "Close-up of the cut and torn wires"
      },
      {
        "src": "/case/grand-cherokee-wires-repaired.webp",
        "alt": "All three wires repaired and back in loom"
      },
      {
        "src": "/case/grand-cherokee-headlights-on.webp",
        "alt": "Both headlights working after the repair"
      }
    ]
  }
];
