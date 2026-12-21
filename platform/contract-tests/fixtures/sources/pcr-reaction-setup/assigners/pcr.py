"""Pure stateless Python worker Assigner for PCR nuclease-free water calculation."""

from __future__ import annotations

from typing import Any


def calc_water(inputs: dict[str, Any]) -> dict[str, Any]:
    total = float(inputs["total_reaction_volume_ul"])
    master_mix = float(inputs["master_mix_2x_ul"])
    fwd = float(inputs["row.primer_fwd_ul"])
    rev = float(inputs["row.primer_rev_ul"])
    template = float(inputs["row.template_dna_ul"])
    water = round(total - master_mix - fwd - rev - template, 4)
    if water.is_integer():
        water_out: int | float = int(water)
    else:
        water_out = water
    return {"row.water_ul": water_out}
