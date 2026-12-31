# PLUGINS:
# 1. Find all immediate subdirectories under 'plugins/'.
# 2. 'patsubst' removes the "plugins/" prefix, leaving just the plugin IDs (e.g., CommunityScriptsUILibrary, OCountStatistics).
PLUGINS := $(patsubst plugins/%,%,$(wildcard plugins/*))

# ZIP_FILES:
# Constructs a list of expected .zip file paths in the 'bin/' directory based on the discovered plugins above
# This list is used as a dependency for the 'index.yml' target, ensuring all zips exist before the index is generated.
ZIP_FILES := $(patsubst %,bin/%.zip,$(PLUGINS))

# The release builder can override this to use its own generator for every
# checked-out branch.
GENERATE_INDEX_SCRIPT ?= ./generate_index_from_zips.sh

.PHONY: all
all: index.yml

index.yml: $(ZIP_FILES)
	@echo "Generating index.yml..."
	@$(GENERATE_INDEX_SCRIPT)

# To build 'bin/%.zip' look for 'plugins/%', (i.e. 'bin/PluginName.zip' -> 'plugins/PluginName').
bin/%.zip: plugins/%
	@mkdir -p bin
	@echo "Zipping $< -> $@..."
	# Build from a temporary copy with normalized timestamps and sorted entries.
	# This makes identical plugin contents produce identical ZIPs in clean CI checkouts.
	@zip_path="$(CURDIR)/$@"; \
	tmp_dir=$$(mktemp -d); \
	trap 'rm -rf "$$tmp_dir"' 0; \
	cp -a "$</." "$$tmp_dir/"; \
	find "$$tmp_dir" -exec touch -h -d '2000-01-01 00:00:00 UTC' {} +; \
	cd "$$tmp_dir" && \
	find . -type f -print | sed 's#^\./##' | LC_ALL=C sort | \
	zip -X -q "$$zip_path" -@

# Dynamic Dependencies for .zip files:
# Dynamically create specific dependencies for each '.zip' file.
# Each 'bin/PluginName.zip' has a dependency on *every* file found within its corresponding 'plugins/PluginName' directory.
# If any source file within a plugin's directory changes, the corresponding '.zip' file will be considered out-of-date and recreated.
$(foreach plugin,$(PLUGINS),$(eval bin/$(plugin).zip: $(shell find plugins/$(plugin) -type f)))
