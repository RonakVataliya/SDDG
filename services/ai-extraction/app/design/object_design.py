"""Object design (Lecture 25), in plain code (no LLM): the component diagram drawn from the confirmed subsystems
(each subsystem a component, its services the interfaces it provides, depends_on the ones it requires) and the
deployment diagram drawn from the nodes the user placed the subsystems on."""
from app.rendering.escape import AliasMap, puml

NODE_KINDS = {"device": "device", "execution_environment": "execution environment"}


def component_diagram(subsystems):
    alias = AliasMap("c")
    lines = ["@startuml", "skinparam shadowing false", "skinparam componentStyle uml2"]
    provided = {}
    for s in subsystems:
        lines.append(f'component "{puml(s["name"], 80)}" as {alias(s["id"])}')
        provided[s["id"]] = []
        for n, service in enumerate(s.get("services", [])):
            i = alias(f"{s['id']}\0{n}")
            provided[s["id"]].append(i)
            lines += [f'interface "{puml(service["name"])}" as {i}', f"{alias(s['id'])} -- {i}"]
    for s in subsystems:
        for target in s.get("depends_on", []):
            if target in provided:  # the API refuses unknown ids; a stale copy may still hold one
                lines += [f"{alias(s['id'])} ..> {i} : uses" for i in provided[target]] or \
                         [f"{alias(s['id'])} ..> {alias(target)} : uses"]
    lines.append("@enduml")
    return "\n".join(lines)


def deployment_diagram(nodes, links, names):
    alias = AliasMap("n")
    lines = ["@startuml", "skinparam shadowing false"]
    for node in nodes:
        lines.append(f'node "{puml(node["name"], 80)}" <<{NODE_KINDS[node["kind"]]}>> as {alias(node["id"])} {{')
        lines += [f'  component "{puml(names[s], 80)}" as {alias(node["id"] + chr(0) + s)}'
                  for s in node.get("subsystem_ids", []) if s in names]
        lines.append("}")
    lines += [f"{alias(link['source'])} -- {alias(link['target'])}" + (f" : {puml(link['label'])}" if link.get("label") else "")
              for link in links]
    lines.append("@enduml")
    return "\n".join(lines)


def derive_object_design(content, model=None):
    """{nodes, links, reuse} and the model with the decomposition's subsystems -> {component_diagram,
    deployment_diagram, warnings}. Warnings never block."""
    subsystems = (model or {}).get("subsystems", [])
    names = {s["id"]: s["name"] for s in subsystems}
    nodes = content.get("nodes", [])
    placed = {s for node in nodes for s in node.get("subsystem_ids", [])}
    warnings = [{"code": "unplaced_subsystem", "subsystem_ids": [s["id"]],
                 "message": f"{s['name']} runs on no node of the deployment diagram."}
                for s in subsystems if s["id"] not in placed]
    return {
        "component_diagram": component_diagram(subsystems),
        "deployment_diagram": deployment_diagram(nodes, content.get("links", []), names),
        "warnings": warnings,
    }
