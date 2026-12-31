#!/bin/bash

# Generate index.yml from plugin ZIPs and plugin YML files.
# Exit immediately if a command exits with a non-zero status.
set -e

if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is required to determine plugin commit dates." >&2
    exit 1
fi

# Use a temporary file to collect new YAML entries.
TEMP_YAML_ENTRIES_FILE=$(mktemp)
trap 'rm -f "$TEMP_YAML_ENTRIES_FILE"' EXIT

# Process each zip file in the bin directory.
for zip_output_path in bin/*.zip; do
    if [[ -f "$zip_output_path" ]]; then
        zip_filename=$(basename "$zip_output_path")
        plugin_id="${zip_filename%.zip}"
        plugin_dir="plugins/$plugin_id"
        plugin_yml_file="$plugin_dir/$plugin_id.yml"

        if [[ -f "$plugin_yml_file" ]]; then
            echo "Processing plugin: $plugin_id" >&2

            # Extract name and version from the plugin's YML file.
            plugin_name=$(yq -r '.name' "$plugin_yml_file")
            plugin_version=$(yq -r '.version' "$plugin_yml_file")

            # Calculate SHA256 hash.
            sha256=$(sha256sum "$zip_output_path" | awk '{print $1}')
            echo "  SHA256: $sha256" >&2

            # Use the plugin's last commit date so clean CI checkouts do not
            # change the index when the plugin has not changed.
            if ! current_date=$(TZ=UTC0 git log -n 1 --date="format-local:%F %T" --pretty=format:%ad -- "$plugin_dir"); then
                echo "Error: could not read the commit date for $plugin_id." >&2
                exit 1
            fi
            if [[ -z "$current_date" ]]; then
                echo "Error: no commit found for $plugin_id at $plugin_dir." >&2
                exit 1
            fi
            echo "  Date: $current_date" >&2

            # Metadata comes from the plugin YML
            formatted_metadata=""
            plugin_description=$(yq -r '.description // ""' "$plugin_yml_file")
            if [[ -n "$plugin_description" ]]; then
                formatted_metadata=$(yq -y '{"description": .description}' "$plugin_yml_file" | sed 's/^/    /')
                formatted_metadata="  metadata:\n$formatted_metadata"
            fi

            # Dependencies come from the plugin YML's ui.requires list.
            formatted_requires=""
            plugin_requires=$(yq -y '.ui.requires // []' "$plugin_yml_file")
            if [[ -n "$plugin_requires" && "$plugin_requires" != "[]" && "$plugin_requires" != "null" ]]; then
                if [[ "${plugin_requires:0:1}" == "[" ]]; then
                    # A JSON-style array needs conversion to YAML.
                    formatted_requires=$(echo "$plugin_requires" | yq -y | sed 's/^/    /')
                else
                    formatted_requires=$(echo -e "$plugin_requires" | sed 's/^/    /')
                fi
                formatted_requires="  requires:\n$formatted_requires"
            fi

            # Construct the YAML entry for the current plugin.
            plugin_entry="- id: $plugin_id\n  name: $plugin_name\n  version: $plugin_version\n  date: $current_date\n  path: $zip_output_path\n  sha256: $sha256"

            if [[ -n "$formatted_metadata" ]]; then
                plugin_entry+="\n$formatted_metadata"
            fi
            if [[ -n "$formatted_requires" ]]; then
                plugin_entry+="\n$formatted_requires"
            fi

            echo -e "$plugin_entry\n" >> "$TEMP_YAML_ENTRIES_FILE"
        else
            echo "Warning: Plugin YML file not found for $plugin_id at $plugin_yml_file. Skipping." >&2
        fi
    fi
done

# Write the collected entries, removing blank lines.
sed '/^$/d' "$TEMP_YAML_ENTRIES_FILE" > index.yml

echo "Successfully generated index.yml from plugin ZIPs and YML files."
